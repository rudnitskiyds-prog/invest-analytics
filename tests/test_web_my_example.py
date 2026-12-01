"""Смоук-тесты режима примера «Моего портфеля» (#/my?example=1, web/CONTRACT.md — «Мой портфель v2» → «Примеры»).
Живая сессия на поддельном ISS (tests/iss_fake.py). Бумаги примера, которых нет в поддельном ISS, на время модуля
добавляются в него синтетическими двойниками (детерминированные ряды по crc32 тикера) — сети нет, реальных котировок нет."""
from __future__ import annotations

import json
import re
from urllib.parse import parse_qs

import pytest

from tests import iss_fake
from tests.test_web_my import KEY, TAB_KEYS, _hscroll, _kpis, _no_bad_text, _tab
from tests.test_web_smoke import IDLE, TIMEOUT, Session, browser, live, server  # noqa: F401  (фикстуры)

_SHARE = iss_fake.SECURITIES["SBER"]
_FUND = iss_fake.SECURITIES["LQDT"]
_OFZ = iss_fake.SECURITIES["SU26238RMFS4"]
EXTRA = {
    **{s: {**_SHARE, "name": f"{s} ПАО ао", "short": s, "isin": None, "hist": [], "issuer": f"ПАО {s}"} for s in ("GAZP", "LKOH", "MOEX", "TATN")},
    **{s: {**_FUND, "name": f"БПИФ {s}", "short": s, "isin": None} for s in ("SBMX", "TMOS")},
    **{s: {**_OFZ, "name": f"ОФЗ {s[2:7]}", "short": f"ОФЗ {s[2:7]}", "isin": None} for s in ("SU26243RMFS4", "SU26248RMFS3")},
    **{s: {**_OFZ, "board": "TQCB", "name": f"Облигация {s}", "short": s, "isin": s, "type": "exchange_bond",
           "typename": "Биржевая облигация", "issuer": "ООО «Эмитент»"} for s in ("RU000A106565", "RU000A1066J2", "RU000A1078S8", "RU000A107RZ0")},
}


@pytest.fixture(scope="module", autouse=True)
def example_securities():
    added = [k for k in EXTRA if k not in iss_fake.SECURITIES]
    for k in added:
        iss_fake.SECURITIES[k] = EXTRA[k]
    try:
        yield
    finally:
        for k in added:
            iss_fake.SECURITIES.pop(k, None)


def _query(page) -> dict:
    h = page.evaluate("() => location.hash")
    return {k: v[0] for k, v in parse_qs(h.split("?", 1)[1] if "?" in h else "").items()}


def _open_example(s: Session):
    s.goto("", "#/my?example=1")
    page = s.page
    page.wait_for_selector("#my-root .my-example", timeout=TIMEOUT)
    page.wait_for_selector(".my-pane .kpis .kpi-value", timeout=TIMEOUT)
    page.wait_for_function(IDLE, timeout=TIMEOUT)
    return page


def _example_names(page) -> list[str]:
    return page.evaluate("async () => (await import('/web/lib/portfolio-example.js')).EXAMPLE_STATE.portfolios.map((p) => p.name)")


def test_example_all_tabs_open_cleanly(live):
    page = _open_example(live)
    assert "пример" in page.locator("#my-root .my-example").inner_text().lower()
    assert page.get_by_role("button", name="Скопировать пример себе").count() == 1
    assert page.get_by_role("link", name="Выйти из примера").count() >= 1
    assert [page.locator(f"#my-tab-{k}").count() for k in TAB_KEYS] == [1] * 8
    kp = _kpis(page)
    assert "Стоимость" in kp and re.search(r"\d", kp["Стоимость"]), kp
    for key in TAB_KEYS:
        _tab(page, key)
        assert _query(page).get("example") == "1", f"вкладка {key}: режим примера потерян"
        assert page.locator("#my-pane .notice-error").count() == 0, (key, page.locator("#my-pane").inner_text()[:1000])
        assert page.locator("#my-pane").inner_text().strip(), f"вкладка {key} пустая"
        _no_bad_text(page, "#my-root")
    # в примере ничего нельзя удалить и ничего не сохраняется
    _tab(page, "ops")
    assert page.locator("#my-pane").get_by_role("button", name=re.compile("Удалить")).count() == 0
    assert page.evaluate(f"() => localStorage.getItem('{KEY}')") is None
    live.check_clean()


def test_example_picker_changes_query(live):
    page = _open_example(live)
    page.click("#my-pick-btn")
    page.wait_for_selector("#my-pick-menu:not([hidden])", timeout=TIMEOUT)
    boxes = page.locator("#my-pick-menu input[type=checkbox]")
    assert boxes.count() == 4, "«Все портфели» + 3 портфеля примера"
    boxes.nth(1).uncheck()                     # убрать первый портфель → в расчёте 2 и 3
    page.wait_for_function("() => /[?&]p=/.test(location.hash)", timeout=TIMEOUT)
    q = _query(page)
    assert q.get("p") == "2,3" and q.get("example") == "1", q
    page.wait_for_selector(".my-pane .kpis .kpi-value", timeout=TIMEOUT)
    assert "2 портфеля" in page.locator("#my-pick-btn").inner_text()
    _no_bad_text(page, "#my-root")
    # «Все портфели» — параметр p убирается
    page.locator("#my-pick-menu input[type=checkbox]").nth(0).check()
    page.wait_for_function("() => !/[?&]p=/.test(location.hash)", timeout=TIMEOUT)
    assert "Все портфели" in page.locator("#my-pick-btn").inner_text()
    # выбор одного портфеля через query
    page.evaluate("() => { location.hash = '#/my?example=1&p=3'; }")
    page.wait_for_function("() => document.querySelector('#my-pick-btn') && !document.querySelector('#my-pick-btn').textContent.includes('Все')", timeout=TIMEOUT)
    assert _example_names(page)[2] in page.locator("#my-pick-btn").inner_text()
    assert page.evaluate(f"() => localStorage.getItem('{KEY}')") is None
    live.check_clean()


def test_example_copy_creates_portfolios(live):
    page = _open_example(live)
    names = _example_names(page)
    page.get_by_role("button", name="Скопировать пример себе").click()
    page.wait_for_function("() => !location.hash.includes('example=1')", timeout=TIMEOUT)
    page.wait_for_selector(".notice-ok", timeout=TIMEOUT)
    st = json.loads(page.evaluate(f"() => localStorage.getItem('{KEY}')"))
    assert [p["name"] for p in st["portfolios"]] == names
    assert len(st["assets"]) == 3 and st["valuations"] and st["transactions"]
    assert page.locator("#my-root .my-example").count() == 0, "после копирования — свои портфели, не пример"
    # повторное копирование: совпавшие названия получают суффикс « (пример)»
    page.evaluate("() => { location.hash = '#/my?example=1'; }")
    page.wait_for_selector("#my-root .my-example", timeout=TIMEOUT)
    page.get_by_role("button", name="Скопировать пример себе").click()
    page.wait_for_function("() => !location.hash.includes('example=1')", timeout=TIMEOUT)
    st = json.loads(page.evaluate(f"() => localStorage.getItem('{KEY}')"))
    assert [p["name"] for p in st["portfolios"]] == names + [f"{n} (пример)" for n in names]
    live.check_clean()


def test_example_mobile_375_no_horizontal_scroll(browser, server):
    s = Session(browser, server, live=True, width=375)
    try:
        page = _open_example(s)
        page.wait_for_timeout(300)
        assert _hscroll(page) <= 0, f"обзор: +{_hscroll(page)} px"
        for key in TAB_KEYS[1:]:
            _tab(page, key)
            page.wait_for_timeout(300)
            assert _hscroll(page) <= 0, f"вкладка {key}: +{_hscroll(page)} px"
        _tab(page, "overview")
        page.click("#my-pick-btn")
        page.wait_for_selector("#my-pick-menu:not([hidden])", timeout=TIMEOUT)
        assert _hscroll(page) <= 0, f"открытое меню портфелей: +{_hscroll(page)} px"
        s.check_clean()
    finally:
        s.close()
