"""Смоук-тесты страницы «НПФ» (#/npf, web/CONTRACT.md). Живая сессия harness (tests/test_web_smoke.py),
данные — настоящие public/data/npf/ через статический сервер; сети нет."""
from __future__ import annotations

import json
import re

from tests.test_web_smoke import IDLE, TIMEOUT, Session, browser, live, server  # noqa: F401  (фикстуры)

BAD = re.compile(r"\b(NaN|undefined|null|Infinity)\b")
RESERVES_REF = "3 166 787 773 734,94"   # ₽, итог отчётности Банка России на 31.03.2026


def _norm(s: str) -> str:
    return re.sub(r"[\s  ]+", " ", s)


def _open(live, hash_="#/npf"):
    live.goto("", hash_)
    live.page.wait_for_selector("#npf-pane .kpis .kpi, #npf-pane .notice", timeout=TIMEOUT)
    return live.page


def _kpis(page) -> dict[str, str]:
    return {k.locator(".kpi-name").inner_text(): _norm(k.locator(".kpi-value").inner_text() + " | " + k.locator(".kpi-sub").inner_text()) for k in page.locator("#npf-pane .kpis .kpi").all()}


def _no_bad(page, sel="#npf-root"):
    text = page.locator(sel).inner_text()
    assert not BAD.findall(text), [ln for ln in text.splitlines() if BAD.search(ln)][:5]


def _hscroll(page) -> int:
    return page.evaluate("() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth")


def _tab(page, name):
    page.get_by_role("tab", name=name, exact=True).first.click()


def test_npf_market_default_and_reference_kpi(live):
    page = _open(live)
    assert live.visible_panel() == ["panel-npf"]
    assert page.locator("#nav-sub-btn[aria-current=page]").count() == 1 and page.locator("a[data-nav=npf]").count() == 0
    assert page.locator("#npf-root h2").inner_text() == "НПФ"
    head = _norm(page.locator(".npf-meta").inner_text())
    assert "Данные на" in head and "Раскрытие НПФ и Банк России" in head
    # режим по умолчанию: резервы, отчёты о структуре; вкладка «Рынок» выбрана
    assert page.locator("#npf-kind-0").get_attribute("aria-pressed") == "true"
    assert page.locator("#npf-src-struct").get_attribute("aria-pressed") == "true"
    assert page.locator("#npf-tab-market").get_attribute("aria-selected") == "true"
    assert page.locator("#npf-pane").get_attribute("aria-labelledby") == "npf-tab-market"
    assert page.locator("#npf-m-month").input_value() == "2026-06"
    page.select_option("#npf-m-month", "2026-03")
    k = _kpis(page)
    assert RESERVES_REF in k["Пенсионные резервы"], k
    assert k["Пенсионные резервы"].startswith("3,17 трлн ₽"), k
    first_in_top = _norm(page.locator("#npf-pane .npf-barrow").first.inner_text())
    assert "Благосостояние" in first_in_top and "666,5" in first_in_top
    # график, тепловая карта, топ фондов, сортировка
    assert page.locator("#npf-pane canvas").count() == 1
    rows = page.locator("#npf-pane table.npf-heat tbody tr").count()
    assert rows >= 30
    first = page.locator("#npf-pane table.npf-heat tbody tr th a").first.inner_text()
    page.click("#npf-sort-name")
    assert page.locator("#npf-sort-name").evaluate("(b) => b === document.activeElement"), "фокус остаётся на заголовке после сортировки"
    assert page.locator("th[aria-sort=ascending]").count() == 1
    assert page.locator("#npf-pane table.npf-heat tbody tr th a").first.inner_text() != first or rows == 1
    _no_bad(page)
    live.check_clean()


def test_npf_fund_page_compare_and_tabs_keyboard(live):
    page = _open(live)
    page.locator("#npf-pane table.npf-heat tbody tr th a", has_text="НПФ Сбербанка").first.click()
    page.wait_for_selector("#npf-ftab-overview", timeout=TIMEOUT)
    assert live.hash() == "#/npf/fund/sber"
    assert page.locator(".npf-fundname").inner_text() == "НПФ Сбербанка"
    k = _kpis(page)
    assert "АУМ · активы до обязательств" in k and "СЧА · чистые активы" in k, list(k)
    assert page.locator("#npf-pane canvas").count() >= 2     # структура по датам, кольцо, стоимость
    # вкладки фонда: стрелки и Home/End, роль tabpanel
    page.locator("#npf-ftab-overview").focus()
    page.keyboard.press("ArrowRight")
    page.wait_for_selector("#npf-ftab-holdings[aria-selected=true]", timeout=TIMEOUT)
    assert page.locator("#npf-ftab-holdings").evaluate("(b) => b === document.activeElement")
    page.wait_for_selector("#npf-fpane table tbody tr", timeout=TIMEOUT)
    page.fill("#npf-h-q", "ОФЗ")
    page.wait_for_function("() => /из \\d+ строк/.test(document.querySelector('#npf-fpane [role=status]').textContent)", timeout=TIMEOUT)
    assert page.locator("#npf-h-q").evaluate("(b) => b === document.activeElement"), "фокус остаётся в поле поиска"
    for name in ("Эмитенты", "Сравнение дат", "Сверка со структурой", "Источники"):
        _tab(page, name)
        page.wait_for_selector("#npf-fpane table", timeout=TIMEOUT)
        assert page.locator("#npf-fpane .notice-error").count() == 0
    _no_bad(page)
    # возврат по «назад» ведёт на рынок
    page.go_back()
    page.wait_for_selector("#npf-pane table.npf-heat", timeout=TIMEOUT)
    assert live.hash() == "#/npf"
    # сравнение фондов
    _tab(page, "Сравнение фондов")
    page.wait_for_selector("#npf-pane .npf-chips", timeout=TIMEOUT)
    assert live.hash() == "#/npf/compare"
    assert page.locator(".npf-chip[aria-pressed=true]").count() == 5
    assert page.locator("#npf-pane canvas").count() == 1 and page.locator("#npf-pane table tbody tr").count() > 3
    page.locator(".npf-chip[aria-pressed=false]").first.click()
    page.wait_for_function("() => document.querySelectorAll('.npf-chip[aria-pressed=true]').length === 6", timeout=TIMEOUT)
    assert page.locator(".npf-chip[aria-pressed=true]").count() == 6
    _no_bad(page)
    live.check_clean()


def test_npf_search_issuer_and_kind_switch(live):
    page = _open(live)
    page.fill("#npf-q", "Минфин")
    page.wait_for_selector("#npf-list [role=option]", timeout=TIMEOUT)
    assert page.locator("#npf-q").get_attribute("aria-expanded") == "true"
    assert "Минфин" in page.locator("#npf-list").inner_text()
    page.keyboard.press("ArrowDown")
    assert page.locator("#npf-q").get_attribute("aria-activedescendant") == "npf-opt-1"
    page.keyboard.press("ArrowUp")
    page.keyboard.press("Enter")
    page.wait_for_selector("#npf-s-back", timeout=TIMEOUT)
    assert live.hash().startswith("#/npf/securities/")
    assert page.locator("#npf-pane canvas").count() == 1 and page.locator("#npf-pane table tbody tr").count() >= 1
    assert page.locator("#npf-pane .kpis .kpi").count() == 4
    _no_bad(page)
    page.click("#npf-s-back")
    page.wait_for_selector("#npf-pane .npf-grid2 table", timeout=TIMEOUT)
    assert live.hash() == "#/npf/securities"
    # поиск по тексту в самом разделе
    page.fill("#npf-s-q", "Минфин")
    page.wait_for_function("() => /по запросу/i.test(document.querySelector('#npf-pane').textContent)", timeout=TIMEOUT)
    assert page.locator("#npf-s-q").evaluate("(b) => b === document.activeElement")
    # вид средств: накопления и «вместе»
    _tab(page, "Рынок")
    page.wait_for_selector("#npf-pane .kpis", timeout=TIMEOUT)
    page.click("#npf-kind-1")
    page.wait_for_function("() => document.querySelector('#npf-kind-1').getAttribute('aria-pressed') === 'true'", timeout=TIMEOUT)
    assert page.locator("#npf-kind-1").evaluate("(b) => b === document.activeElement")
    assert _kpis(page)["Пенсионные накопления"].startswith("3,60 трлн ₽")
    page.click("#npf-kind-all")
    assert page.locator("#npf-src-struct").is_enabled()
    assert page.locator("#npf-src-struct").get_attribute("aria-pressed") == "true"
    assert _kpis(page)["Резервы и накопления"].startswith("6,89 трлн ₽")
    assert page.locator("#npf-pane canvas").count() == 1
    page.click("#npf-mode-value")
    assert page.locator("#npf-mode-value").get_attribute("aria-pressed") == "true"
    page.wait_for_function("() => window.Chart?.getChart(document.querySelector('#npf-pane canvas'))", timeout=TIMEOUT)
    ofz = page.locator("#npf-pane canvas").evaluate("(canvas) => window.Chart.getChart(canvas).data.datasets[0].data.at(-1)")
    assert round(ofz, 3) == 3.044
    page.click("#npf-src-comp")
    assert page.locator("#npf-src-comp").get_attribute("aria-pressed") == "true"
    assert "Активы под наблюдением" in _kpis(page)
    assert page.locator("#npf-pane canvas").count() == 1
    _no_bad(page)
    live.check_clean()


def test_npf_data_section(live):
    page = _open(live, "#/npf/data")
    page.wait_for_selector("#npf-pane .npf-cov", timeout=TIMEOUT)
    assert page.locator("#npf-tab-data").get_attribute("aria-selected") == "true"
    assert page.locator("#npf-pane .kpis .kpi").count() == 5
    assert page.locator(".npf-cov tbody tr").count() == 33
    assert page.locator("#npf-pane details.npf-det").count() >= 5
    with page.expect_download() as dl:
        page.click("#npf-d-struct")
    assert dl.value.suggested_filename == "npf-structure-all.csv"
    _no_bad(page)
    live.check_clean()


def test_npf_mobile_no_horizontal_scroll(browser, server):
    s = Session(browser, server, live=True, width=375)
    try:
        page = _open(s)
        assert _hscroll(page) <= 0, _hscroll(page)
        assert page.evaluate("() => { const w = document.querySelector('#npf-pane .table-wrap'); return w.scrollWidth > w.clientWidth; }"), "тепловая карта прокручивается внутри контейнера"
        for hash_ in ("#/npf/fund/sber", "#/npf/compare", "#/npf/securities", "#/npf/data"):
            s.goto("", hash_)
            page.wait_for_selector("#npf-pane .kpis, #npf-pane .npf-chips, #npf-pane table", timeout=TIMEOUT)
            assert _hscroll(page) <= 0, (hash_, _hscroll(page))
        s.check_clean()
    finally:
        s.close()


def test_npf_load_error_and_retry(live):
    page = live.page
    page.add_init_script("""(() => { const f = window.fetch; window.__fail = true;
        window.fetch = (u, ...a) => (window.__fail && String(u).includes('/npf/') ? Promise.reject(new TypeError('Failed to fetch')) : f(u, ...a)); })()""")
    live.goto("", "#/npf")
    page.wait_for_selector("#npf-retry", timeout=TIMEOUT)
    assert "Не удалось загрузить данные НПФ" in page.locator("#npf-root .notice-error").inner_text()
    page.evaluate("() => { window.__fail = false; }")
    page.click("#npf-retry")
    page.wait_for_selector("#npf-pane .kpis .kpi", timeout=TIMEOUT)
    assert page.locator("#npf-retry").count() == 0
    live.check_clean(allow=(r"Failed to fetch",))


def test_npf_fund_site_link_only_http(live):
    page = live.page

    def patch(r):   # подмена данных: у «sber» небезопасный адрес сайта
        body = json.loads(r.fetch().body())
        for f in body["funds"]:
            if f["id"] == "sber":
                f["url"] = "javascript:alert(1)"
        r.fulfill(status=200, content_type="application/json", body=json.dumps(body, ensure_ascii=False))
    page.route("**/public/data/npf/meta.json*", patch)
    live.goto("", "#/npf/fund/sber")
    page.wait_for_selector("#npf-ftab-overview", timeout=TIMEOUT)
    assert page.locator(".npf-fundname").inner_text() == "НПФ Сбербанка"
    assert page.locator("a[href^='javascript:']").count() == 0
    assert page.locator("a", has_text="Сайт фонда").count() == 0
    page.get_by_label("Выбрать фонд").select_option(index=0)   # у другого фонда ссылка на месте
    page.wait_for_selector("a.btn:has-text('Сайт фонда')", timeout=TIMEOUT)
    live.check_clean()


def test_npf_fund_site_link_attrs(live):
    page = _open(live, "#/npf/fund/sber")
    page.wait_for_selector("#npf-ftab-overview", timeout=TIMEOUT)
    links = page.locator("a.btn", has_text="Сайт фонда")
    if links.count():
        assert links.first.get_attribute("rel") == "noopener noreferrer" and links.first.get_attribute("target") == "_blank"
        assert re.match(r"https?://", links.first.get_attribute("href"), re.I)


def test_npf_bad_percent_and_unknown_fund(live):
    page = _open(live)
    page.evaluate("() => { location.hash = '#/npf/fund/100%25'; }")
    page.wait_for_selector("#npf-ftab-overview", timeout=TIMEOUT)
    assert "не найден" in page.locator("#npf-pane .notice-warn").inner_text()
    assert "Фонд «100%» не найден, показан" in page.locator("#npf-pane .notice-warn").inner_text()
    assert page.title().startswith("НПФ — Фонд")
    page.evaluate("() => { location.hash = '#/npf/nothing'; }")
    page.wait_for_selector("#npf-pane .notice-warn", timeout=TIMEOUT)
    assert "Раздел «nothing» не найден" in page.locator("#npf-pane .notice-warn").inner_text()
    assert page.title() == "НПФ — Рынок — FinServ"
    page.evaluate("() => { location.hash = '#/portfolio/100%25'; }")   # портфели: тот же разбор без второго decode
    live.check_clean()


def test_npf_timer_stops_when_leaving(live):
    page = _open(live, "#/npf/fund/sber")
    page.wait_for_selector("#npf-t-play", timeout=TIMEOUT)
    page.evaluate("""() => { window.__draws = 0; new MutationObserver(() => { window.__draws++; })
        .observe(document.querySelector('#npf-pane'), { childList: true, subtree: true }); }""")
    page.click("#npf-t-play")
    page.wait_for_function("() => window.__draws > 0", timeout=TIMEOUT)
    page.evaluate("() => { location.hash = '#/screener/stocks'; }")
    page.wait_for_function("() => document.querySelector('#panel-npf').hidden", timeout=TIMEOUT)
    page.wait_for_timeout(300)
    n = page.evaluate("() => window.__draws")
    page.wait_for_timeout(2000)    # тик таймера 800 мс: за это время были бы ещё перерисовки
    assert page.evaluate("() => window.__draws") == n
    assert page.title().startswith("Скринеры")


def test_npf_csv_qty_uses_comma(live):
    page = _open(live, "#/npf/fund/sber")
    page.wait_for_selector("#npf-ftab-overview", timeout=TIMEOUT)
    page.evaluate("""() => { window.__csv = []; const C = Blob; window.Blob = class extends C { constructor(p, o) { super(p, o); window.__csv.push(String(p[0])); } }; }""")
    page.get_by_role("tab", name="Состав", exact=False).first.click()
    btn = page.locator("#npf-h-csv")
    btn.wait_for(timeout=TIMEOUT)
    btn.click()
    csv = page.evaluate("() => window.__csv.at(-1)")
    head, *rows = csv.lstrip("﻿").split("\r\n")
    col = head.split(";").index("Количество")
    qtys = [r.split(";")[col] for r in rows if r]
    assert qtys and not any(re.fullmatch(r"-?\d+\.\d+", q) for q in qtys), qtys[:5]
    assert any("," in q for q in qtys) or all(re.fullmatch(r"-?\d*", q) for q in qtys)


def test_npf_focus_not_on_page_heading(live):
    live.goto("", "#/")
    page = live.page
    page.click("#nav-sub-btn")
    page.click("#nav-screeners a[href='#/npf']")
    page.wait_for_selector("#npf-pane .kpis .kpi", timeout=TIMEOUT)
    assert page.evaluate("() => document.activeElement.id") == "npf-pane"
    assert page.evaluate("() => getComputedStyle(document.activeElement).outlineStyle") == "none", "после клика мышью рамки нет"
    page.keyboard.press("Tab")
    page.keyboard.press("Shift+Tab")
    assert page.evaluate("() => document.activeElement.tagName") != "H2"
    page.evaluate("() => { location.hash = '#/docs'; }")
    page.wait_for_function("() => !document.querySelector('#panel-method').hidden")
    assert page.evaluate("() => getComputedStyle(document.querySelector('#panel-method h1, #panel-method h2')).outlineStyle") == "none"


# ---------------------------------------------------------------- «Рейтинги» (yields.json)
def _rank_open(live, hash_="#/npf/ranking"):
    live.goto("", hash_)
    live.page.wait_for_selector("#npf-pane .npf-rank tbody tr, #npf-pane .notice, #npf-y-retry", timeout=TIMEOUT)
    return live.page


def _num(s: str) -> float:
    return float(_norm(s).replace(" ", "").replace(",", ".").replace("%", "").replace("−", "-"))


def _rank_rows(page):
    return [[_norm(c.inner_text()) for c in tr.locator("th,td").all()] for tr in page.locator(".npf-rank tbody tr").all()]


def _capture_csv(page):
    page.evaluate("""() => { window.__csv = []; const C = Blob; window.Blob = class extends C { constructor(p, o) { super(p, o); window.__csv.push(String(p[0])); } }; }""")


def test_npf_ranking_opens_and_psb_reference(live):
    page = _rank_open(live)
    assert page.locator("#npf-tab-ranking").get_attribute("aria-selected") == "true"
    assert [t.inner_text() for t in page.locator("#npf-root [role=tab]").all()[:4]] == ["Рынок", "Фонд", "Сравнение фондов", "Рейтинги"]
    assert page.locator("#npf-r-year").input_value() == "2025"
    page.click("#npf-kind-0")
    page.wait_for_function("() => document.querySelector('#npf-kind-0').getAttribute('aria-pressed') === 'true'")
    rows = _rank_rows(page)
    psb = next(r for r in rows if "ПСБ" in r[2])
    assert "16,82" in psb[3], psb
    assert "22 047 825 218,44" in psb[5], psb
    vals = [_num(r[3]) for r in rows]
    assert vals == sorted(vals, reverse=True), vals[:8]
    assert rows[0][0] == "1"
    k = _kpis(page)
    assert {"Средняя взвешенная", "Средняя простая", "Фондов в рейтинге", "Лидер"} <= set(k)
    assert page.locator("#npf-pane .npf-chip[aria-pressed=true]").count() == 3
    assert page.locator("#npf-pane canvas").count() == 1
    assert "Доходность прошлых периодов не гарантирует будущую" in page.locator("#npf-pane").inner_text()
    _no_bad(page)
    live.check_clean()


def test_npf_ranking_controls_and_links(live):
    page = _rank_open(live)
    page.click("#npf-kind-0")
    page.wait_for_function("() => document.querySelector('#npf-kind-0').getAttribute('aria-pressed') === 'true'")
    page.select_option("#npf-r-year", "2024")
    assert page.locator("#npf-r-year").input_value() == "2024"
    assert "за 2024 год" in page.locator("#npf-pane").inner_text()
    page.select_option("#npf-r-year", "2020")   # в 2025 все фонды из мониторинга; в 2020 ещё есть закрытые
    n_all = len(_rank_rows(page))
    # метрика: активы по убыванию
    page.select_option("#npf-r-metric", "assets")
    vals = [_num(r[3]) for r in _rank_rows(page)]
    assert vals == sorted(vals, reverse=True) and vals[0] > 1e11
    page.select_option("#npf-r-metric", "yield_accounts")   # только накопления: при «Резервы» пусто
    assert page.locator(".npf-rank").count() == 0 and "Нет данных за 2020" in page.locator("#npf-pane").inner_text()
    # onlyMatched
    page.select_option("#npf-r-metric", "yield_net")
    page.click("#npf-kind-0")
    page.wait_for_function("() => document.querySelector('#npf-kind-0').getAttribute('aria-pressed') === 'true'")
    page.check("#npf-r-matched")
    rows = _rank_rows(page)
    assert 0 < len(rows) <= 33 and len(rows) < n_all
    assert not any("не в мониторинге" in r[2] for r in rows)
    # ссылка на фонд только у matched
    href = page.locator(".npf-rank tbody a").first.get_attribute("href")
    assert href.startswith("#/npf/fund/")
    page.uncheck("#npf-r-matched")
    assert any("не в мониторинге" in r[2] for r in _rank_rows(page))
    # порядок по возрастанию и сортировка по названию
    page.click("#npf-r-order-asc")
    vals = [_num(r[3]) for r in _rank_rows(page)]
    assert vals == sorted(vals)
    page.click("#npf-r-sort-name")
    names = [r[2].replace(" (не в мониторинге)", "") for r in _rank_rows(page)]
    assert len(set(names)) > 5
    want = page.evaluate("(ns) => [...ns].sort(new Intl.Collator('ru').compare)", names)
    assert names == want and names != sorted(names, key=lambda x: x[::-1])
    assert page.locator("#npf-r-sort-name").locator("xpath=..").get_attribute("aria-sort") == "ascending"
    # подписи зависят от порядка
    k = _kpis(page)
    assert "Замыкает рейтинг" in k and "Лидер" not in k
    assert "Нижние 10" in page.locator("#npf-pane").inner_text()
    # клик по ссылке открывает фонд
    page.check("#npf-r-matched")
    page.locator(".npf-rank tbody a").first.click()
    page.wait_for_selector("#npf-yield-card", timeout=TIMEOUT)
    assert page.evaluate("() => location.hash").startswith("#/npf/fund/")
    _no_bad(page)
    live.check_clean()


def test_npf_ranking_dynamics_chips_max6(live):
    page = _rank_open(live)
    chips = page.locator("#npf-pane .npf-chip")
    for i in range(12):
        c = chips.nth(i)
        if c.get_attribute("aria-pressed") == "false" and not c.is_disabled():
            c.click()
    assert page.locator("#npf-pane .npf-chip[aria-pressed=true]").count() == 6
    assert page.locator("#npf-pane .npf-chip:not([aria-pressed=true])").first.is_disabled()
    live.check_clean()


def test_npf_ranking_csv(live):
    page = _rank_open(live)
    _capture_csv(page)
    page.click("#npf-r-csv")
    csv = page.evaluate("() => window.__csv.at(-1)")
    head, *rows = [r for r in csv.lstrip("﻿").split("\r\n") if r]
    cols = head.split(";")
    assert cols[:4] == ["Год", "Вид средств", "Метрика", "Место"] and "Активы, руб." in cols
    assert len(rows) >= 30
    assert any(r.startswith("2025;") and "ПСБ" in r for r in rows)
    ai = cols.index("Активы, руб.")
    assert any(r.split(";")[ai] == "22047825218,44" for r in rows)
    assert not any(re.search(r'(^|;)"?[=+@]', r) for r in rows)
    # ведущий «-» допустим только у чисел (изменение места), у текста (имя фонда) — с апострофом
    assert not any(re.search(r'(^|;)"?-(?!\d+(,\d+)?(;|"|$))', r) for r in rows)


def test_npf_ranking_csv_formula_injection(live):
    def patch(r):   # имя фонда начинается с «=»
        body = json.loads(r.fetch().body())
        body["funds"][0]["name"] = "=HYPERLINK(\"http://x\")"
        r.fulfill(status=200, content_type="application/json", body=json.dumps(body, ensure_ascii=False))

    live.page.route("**/public/data/npf/yields.json*", patch)
    page = _rank_open(live)
    _capture_csv(page)
    page.click("#npf-r-csv")
    csv = page.evaluate("() => window.__csv.at(-1)")
    assert "'=HYPERLINK" in csv and ";=HYPERLINK" not in csv and ';"=HYPERLINK' not in csv


def test_npf_fund_yield_card_sber(live):
    page = _open(live, "#/npf/fund/sber")
    page.wait_for_selector("#npf-yield-card .npf-table", timeout=TIMEOUT)
    card = _norm(page.locator("#npf-yield-card").inner_text())
    assert "за 2025 год" in card and "12,67" in card and "14,8" in card
    assert re.search(r"Резервы · ПР 12,67 % 14,80 % \d+ из \d+", card), card
    assert "Накопления · ПН" in card and "п. п." in card and "9,74" in card
    assert "не гарантирует" in card
    assert page.locator("#npf-yield-card canvas").count() == 1
    _no_bad(page)
    live.check_clean()


def test_npf_fund_yield_card_without_data(live):
    def patch(r):
        body = json.loads(r.fetch().body())
        next(f for f in body["funds"] if f["id"] == "sber")["rows"] = {}   # число записей не меняем: иначе «файл устарел»
        r.fulfill(status=200, content_type="application/json", body=json.dumps(body, ensure_ascii=False))

    live.page.route("**/public/data/npf/yields.json*", patch)
    page = _open(live, "#/npf/fund/sber")
    page.wait_for_function("() => document.querySelector('#npf-pane').innerText.includes('нет годовых данных')", timeout=TIMEOUT)
    live.check_clean()


def test_npf_ranking_yields_failure_retry(live):
    page = live.page
    page.add_init_script("""(() => { const f = window.fetch; window.__fail = true;
        window.fetch = (u, ...a) => (window.__fail && String(u).includes('yields.json') ? Promise.reject(new TypeError('Failed to fetch')) : f(u, ...a)); })()""")
    live.goto("", "#/npf/ranking")
    page.wait_for_selector("#npf-y-retry", timeout=TIMEOUT)
    assert "Не удалось загрузить данные о доходности" in page.locator("#npf-pane .notice-error").inner_text()
    page.evaluate("() => { window.__fail = false; }")
    page.click("#npf-y-retry")
    page.wait_for_selector(".npf-rank tbody tr", timeout=TIMEOUT)
    assert page.locator("#npf-y-retry").count() == 0
    live.check_clean(allow=(r"Failed to fetch",))


def test_npf_ranking_mobile_no_horizontal_scroll(browser, server):
    s = Session(browser, server, live=True, width=375)
    try:
        page = _rank_open(s)
        assert _hscroll(page) <= 0, _hscroll(page)
        s.goto("", "#/npf/fund/sber")
        page.wait_for_selector("#npf-yield-card .npf-table", timeout=TIMEOUT)
        assert _hscroll(page) <= 0, _hscroll(page)
        s.check_clean()
    finally:
        s.close()


def test_npf_isin_uses_montserrat(live):
    page = _open(live, "#/npf/fund/sber")
    page.get_by_role("tab", name="Состав", exact=False).first.click()
    page.wait_for_selector("#npf-pane td.mono", timeout=TIMEOUT)
    ff = page.evaluate("() => getComputedStyle(document.querySelector('#npf-pane td.mono')).fontFamily")
    assert "Montserrat" in ff and "mono" not in ff.lower(), ff
    assert page.evaluate("() => getComputedStyle(document.querySelector('#npf-pane td.mono')).fontVariantNumeric").find("tabular") >= 0


def test_npf_ranking_raw_metric_disables_kind_and_old_year_note(live):
    page = _rank_open(live)
    page.select_option("#npf-r-metric", "reserves")
    assert page.locator("#npf-kind-0").is_disabled() and page.locator("#npf-kind-all").is_disabled()
    assert "вид средств не применяется" in page.locator("#npf-kind-hint").inner_text()
    txt = page.locator("#npf-pane").inner_text()
    assert "пенсионные резервы" in txt and "вместе" not in _kpis(page)["Фондов в рейтинге"]
    page.select_option("#npf-r-metric", "yield_net")
    assert not page.locator("#npf-kind-0").is_disabled()
    page.select_option("#npf-r-year", "2015")
    txt = page.locator("#npf-pane").inner_text()
    assert "с начала года" in txt and "Значение, % годовых" not in txt
    assert page.locator(".npf-rank caption").count() == 1
    assert page.locator(".table-wrap[aria-label]:has(.npf-rank)").count() == 1
    assert "Показаны все" in txt
    live.check_clean()


def test_npf_ranking_min_assets_threshold_hides_micro_funds(live):
    import json
    from pathlib import Path
    data = json.loads((Path(__file__).resolve().parent.parent / "public/data/npf/yields.json").read_text(encoding="utf-8"))
    micro = {f["name"] for f in data["funds"] if f["rows"].get("2014", {}).get("y_res_net") is not None and (f["rows"]["2014"].get("reserves") or 0) < 1e8}
    assert micro
    page = _rank_open(live)
    assert page.locator("#npf-r-min").input_value() == "100000000"
    page.click("#npf-kind-0")
    page.wait_for_function("() => document.querySelector('#npf-kind-0').getAttribute('aria-pressed') === 'true'")
    page.select_option("#npf-r-year", "2014")
    names = {r[2].replace(" (не в мониторинге)", "") for r in _rank_rows(page)}
    assert names and not (names & micro)
    assert "от 100 млн ₽" in _kpis(page)["Фондов в рейтинге"]
    n_def = len(names)
    page.select_option("#npf-r-min", "0")
    names_all = {r[2].replace(" (не в мониторинге)", "") for r in _rank_rows(page)}
    assert len(names_all) > n_def and names_all & micro
    assert "без порога" in _kpis(page)["Фондов в рейтинге"]
    _capture_csv(page)
    page.click("#npf-r-csv")
    assert "Минимальные активы, руб." in page.evaluate("() => window.__csv.at(-1)")
    live.check_clean()


def test_npf_ranking_partial_kind_label(live):
    page = _rank_open(live)
    page.select_option("#npf-r-year", "2025")
    page.select_option("#npf-r-metric", "yield_calc")
    page.click("#npf-kind-all")
    page.wait_for_function("() => document.querySelector('#npf-kind-all').getAttribute('aria-pressed') === 'true'")
    assert "только по резервам" in page.locator("#npf-pane").inner_text()
    page.select_option("#npf-r-metric", "yield_accounts")
    assert "только по накоплениям" in page.locator("#npf-pane").inner_text()
    live.check_clean()


def test_npf_fund_yield_card_psb_full_series(live):
    page = _open(live, "#/npf/fund/psb")
    page.wait_for_selector("#npf-yield-card canvas", timeout=TIMEOUT)
    page.wait_for_function("() => window.Chart && window.Chart.getChart(document.querySelector('#npf-yield-card canvas'))", timeout=TIMEOUT)
    pts = page.evaluate("() => { const c = window.Chart.getChart(document.querySelector('#npf-yield-card canvas')); return [c.data.labels.length, ...c.data.datasets.map((d) => d.data.filter((x) => x != null).length)]; }")
    assert pts[0] == 13 and max(pts[1:]) == 13, pts
    live.check_clean()


def test_npf_kpi_text_stays_inside_cards(live):
    page = _open(live)
    for w in (375, 1280, 1440):
        page.set_viewport_size({"width": w, "height": 900})
        for tab in ("Рынок", "Фонд", "Рейтинги", "Данные и методика"):
            _tab(page, tab)
            page.wait_for_selector("#npf-pane .kpis .kpi", timeout=TIMEOUT)
            bad = page.evaluate("() => [...document.querySelectorAll('#npf-pane .kpi')].filter((k) => k.scrollWidth > k.clientWidth).map((k) => k.innerText)")
            assert not bad, (w, tab, bad)
