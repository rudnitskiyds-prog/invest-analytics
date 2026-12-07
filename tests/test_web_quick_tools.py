"""Браузерные смоук-тесты (демо): корреляции активов и карточки паритета риска на границе Марковица."""
import re

from tests.test_web_smoke import BAD_TEXT, TIMEOUT, Session, browser, demo, server, sync_api  # noqa: F401


def test_demo_correlations_375(browser, server):  # noqa: F811
    s = Session(browser, server, live=False, width=375)
    try:
        s.goto("?demo=1", "#/tools/correlations")
        page = s.page
        page.wait_for_selector("#cr-out table", timeout=TIMEOUT)
        assert s.visible_panel() == ["panel-correlations"]
        text = page.inner_text("#cr-out")
        assert "Средняя корреляция по всем парам" in text and not BAD_TEXT.search(text)
        assert page.locator("#cr-out tbody tr").count() == 4
        assert "—" not in page.locator("#cr-out table").inner_text()
        assert page.evaluate("() => document.documentElement.scrollWidth") <= 375
        s.check_clean()
    finally:
        s.close()


def test_demo_frontier_risk_parity_cards(demo):  # noqa: F811
    demo.goto("?demo=1", "#/tools/frontier")
    page = demo.page
    if not page.locator("#fr-out .card").count():
        page.click("#fr-run")
    for title in ("Паритет риска", "Максимальная диверсификация"):
        card = page.locator("#fr-out section.card").filter(has=page.get_by_role("heading", name=title, exact=True))
        card.wait_for(timeout=TIMEOUT)
        values = card.locator(".stats-line b, td").all_inner_texts()
        assert len(values) > 4 and "—" not in [v.strip() for v in values], values
        assert not BAD_TEXT.search(card.inner_text())
        shares = card.locator("tbody tr td:nth-child(2)").all_inner_texts()
        total = sum(float(re.sub(r"[^\d,.-]", "", v).replace(",", ".")) for v in shares)
        assert abs(total - 100) < 0.5, shares
        if title == "Паритет риска":    # равные вклады в риск
            assert len(set(card.locator("tbody tr td:nth-child(3)").all_inner_texts())) == 1
    demo.check_clean()
