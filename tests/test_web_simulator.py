"""Браузерные тесты симулятора инвестиций #/simulator (демо-данные)."""
from tests.test_web_smoke import BAD_TEXT, TIMEOUT, Session, browser, demo, server, sync_api  # noqa: F401


def _wait(page):
    page.wait_for_selector("#sim-next", timeout=TIMEOUT)
    text = page.inner_text("#sim-out")
    assert not BAD_TEXT.search(text), text
    return text


def test_simulator_default_portfolio(demo):  # noqa: F811
    """Открылась сразу с расчётом: 60/40, итог, кризисы, момент входа, поведение; выбор срока не ломает страницу."""
    demo.goto("?demo=1", "#/simulator/portfolio")
    page = demo.page
    text = _wait(page)
    assert demo.visible_panel() == ["panel-simulator"]
    for word in ("Портфель 60/40", "Проверка кризисами", "Насколько важен момент входа", "Продал в панике", "не индивидуальная инвестиционная рекомендация"):
        assert word in text, word
    assert page.locator("#sim-stress tbody tr").count() == 7
    assert page.locator("#sim-stress tr[data-id='2008']").inner_text().count("нет истории") == 1
    before = page.inner_text("#sim-starts .kpis")
    page.click("#sim-starts [data-k='1']")
    assert page.inner_text("#sim-starts .kpis") != before and "h=1" in page.evaluate("() => location.hash")
    page.select_option("#sim-drop", "10")
    assert "drop=10" in page.evaluate("() => location.hash")
    demo.check_clean()


def test_simulator_crisis_start_and_backtest(demo):  # noqa: F811
    demo.goto("?demo=1", "#/simulator/portfolio")
    page = demo.page
    _wait(page)
    page.click("#sim-stress tr[data-id='2020'] button")
    page.wait_for_function("() => document.querySelector('#sim-result .card-sub')?.textContent.startsWith('31.01.2020')", timeout=TIMEOUT)
    assert page.input_value("#sim-from") == "2020-01-20"
    page.wait_for_selector("#sim-to-bt", timeout=TIMEOUT)
    page.click("#sim-to-bt")
    page.wait_for_function("() => location.hash.startsWith('#/tools/backtest')", timeout=TIMEOUT)
    rows = page.evaluate("() => [...document.querySelectorAll('#bt-pf-table tbody tr')].map((r) => [...r.querySelectorAll('input')].map((i) => i.value))")
    assert [r[0].split(" ")[0] for r in rows] == ["MCFTR", "RGBITR"], rows
    demo.check_clean()


def test_simulator_own_weights_375(browser, server):  # noqa: F811
    """Телефон: свои доли из ссылки, пополнения, правка состава, понятная ошибка; ничего не уезжает вбок."""
    s = Session(browser, server, live=False, width=375)
    try:
        s.goto("?demo=1", "#/simulator/portfolio?src=own&p=MCFTR%3A50%2CGOLD_CBR%3A20&add=5000")
        page = s.page
        assert "Вложено" in _wait(page) or page.locator("#sim-result").count() == 1
        assert "Итого 70 %" in page.inner_text(".sim-own-sum").replace("\xa0", " ").replace(",0", "")
        assert page.evaluate("() => document.documentElement.scrollWidth") <= 375
        assert page.evaluate("() => { const t = document.querySelector('.sim-table').parentElement; return t.scrollWidth <= t.clientWidth + 1; }")
        page.locator(".sim-own-row input").nth(1).fill("-5")
        page.click("#sim-run")
        page.wait_for_selector("#sim-out .notice-error", timeout=TIMEOUT)
        assert "Проверьте долю у MCFTR" in page.inner_text("#sim-out")
        s.check_clean()
    finally:
        s.close()


def test_simulator_my_portfolio_empty(demo):  # noqa: F811
    demo.goto("?demo=1", "#/simulator/portfolio?src=my")
    page = demo.page
    page.wait_for_selector("#sim-out .notice", timeout=TIMEOUT)
    assert "пока нет портфелей" in page.inner_text("#sim-out")
    assert page.locator("#sim-form a[href='#/my']").count() == 1
    demo.check_clean()


def test_simulator_bad_link_and_leave(demo):  # noqa: F811
    """Ссылка с мусором открывается с обычными значениями; правка суммы во время расчёта в него не попадает; уход чистит страницу."""
    demo.goto("?demo=1", "#/simulator/portfolio?p=constructor&till=2015-99-99")
    page = demo.page
    assert "Портфель 60/40" in _wait(page) and "31.12.2025" in page.inner_text("#sim-result .card-sub")
    demo.goto("?demo=1", "#/simulator/portfolio?src=own")
    assert "Свои доли" in _wait(page)
    page.evaluate("""() => { document.querySelector('#sim-run').click();
        const i = document.querySelector('#sim-sum'); i.value = '500000'; i.dispatchEvent(new Event('change'));
        const f = document.querySelector('#sim-from'); f.value = '2020-01-01'; f.dispatchEvent(new Event('change')); }""")
    page.wait_for_function("() => !document.querySelector('#sim-run').disabled", timeout=TIMEOUT)
    _wait(page)
    assert page.inner_text("#sim-result .card-sub").startswith("31.12.2010")
    assert "100 000" in page.inner_text("#sim-result .kpi").replace("\xa0", " ").replace("\u202f", " ")
    page.click("#sim-run")
    page.evaluate("() => { location.hash = '#/docs'; }")
    page.wait_for_function("() => !document.querySelector('#panel-method').hidden", timeout=TIMEOUT)
    page.wait_for_timeout(700)
    assert page.locator("#sim-out > *").count() == 0
    demo.check_clean()


def test_simulator_deposit_and_compare(demo):  # noqa: F811
    """Вклад: до 2014 года ставок нет, кнопка переносит начало; индекс для сравнения выбирается и попадает в адрес."""
    page = demo.page
    demo.goto("?demo=1", "#/simulator/portfolio")
    assert "ставки Банка России есть с 01.2014" in _wait(page)
    page.click("#sim-dep-from")
    page.wait_for_function("() => document.querySelector('#sim-result .hint')?.textContent.startsWith('Вклад')", timeout=TIMEOUT)
    assert page.input_value("#sim-from") == "2014-01-01" and "На годовых вкладах" in _wait(page)
    for key, name in (("GOLD_CBR", "Золото"), ("CORP_CHAIN", "Индекс корп. облигаций"), ("RGBITR", "Индекс ОФЗ")):
        page.select_option("#sim-cmp", key)
        page.click("#sim-run")
        page.wait_for_function("(n) => document.querySelector('#sim-stress thead')?.textContent.includes(n)", arg=name, timeout=TIMEOUT)
        assert name in page.inner_text("#sim-result .kpis") and f"cmp={key}" in page.evaluate("() => location.hash")
    demo.check_clean()
