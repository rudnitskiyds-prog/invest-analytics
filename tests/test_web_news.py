"""Новости на сайте (web/CONTRACT.md, «Новости»). news.json подменяется (Session.news), сети нет."""
from __future__ import annotations

from tests.test_web_my import _fill_portfolio, _add_tx, _tab, D_BUY, LQDT_QTY, LQDT_PRICE
from tests.test_web_smoke import IDLE, TIMEOUT, browser, demo, live, news_item, server  # noqa: F401  (фикстуры)

XSS = '<img src=x onerror="window.__xss=1">Заголовок с разметкой'


def _titles(page, sel):
    return page.locator(f"{sel} .news-title").all_inner_texts()


def test_news_page_tabs_more_source_and_safety(demo):
    demo.news = ([news_item("x", XSS, 0, topic="rate", origin_url="javascript:window.__xss=2")]
                 + [news_item(f"c{i}", f"Компания {i}", i, topic="companies") for i in range(1, 30)]
                 + [news_item("bad", "Опасная ссылка", 1, url="javascript:window.__xss=3")])
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert demo.visible_panel() == ["panel-news"]
    assert page.locator("a[data-nav=news][aria-current=page]").count() == 1
    titles = _titles(page, "#news-root")
    assert len(titles) == 13 and titles[0] == XSS, "крупная первая и ещё 12; разметка — текстом"
    assert page.locator("#news-root .news-lead").count() == 1
    assert all("MarketTwits" in t for t in page.locator("#news-root .news-meta").all_inner_texts())
    page.locator(".news-more").click()
    assert len(_titles(page, "#news-root")) == 25
    page.locator(".news-more").click()
    assert len(_titles(page, "#news-root")) == 30 and page.locator(".news-more").is_hidden()
    assert page.evaluate("() => window.__xss") is None
    assert page.locator("#news-root a[href^='javascript']").count() == 0
    assert page.locator("#news-root img[src='x']").count() == 0

    page.get_by_role("button", name="Ставка и инфляция").click()
    page.wait_for_function("() => document.querySelectorAll('#news-root .news-item').length === 1", timeout=TIMEOUT)
    assert "topic=rate" in demo.hash() and page.locator(".news-more").is_hidden()
    page.get_by_role("button", name="Облигации").click()
    page.wait_for_selector("#news-root .no-data", timeout=TIMEOUT)
    assert "По этой теме новостей пока нет" in page.locator("#news-root").inner_text()
    demo.check_clean()


def test_news_page_unavailable_and_home_block_hidden(demo):
    demo.news = None   # 404
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .notice-error", timeout=TIMEOUT)
    demo.goto("?demo=1", "#/")
    page.wait_for_load_state("networkidle")
    assert page.locator("#home-news").is_hidden()
    demo.check_clean(allow=[r"news\.json"])


def test_home_block_important_first_max_five(demo):
    demo.news = ([news_item(f"n{i}", f"Обычная {i}", i) for i in range(1, 7)]
                 + [news_item("imp", "Важная и старая", 40, important=True),
                    news_item("old", "Важная старше двух суток", 50, important=True)])
    demo.goto("?demo=1")
    page = demo.page
    page.wait_for_selector("#home-news .news-item", timeout=TIMEOUT)
    assert _titles(page, "#home-news") == ["Важная и старая", "Обычная 1", "Обычная 2", "Обычная 3", "Обычная 4"]
    assert page.locator("#home-news a.more").get_attribute("href") == "#/news"
    demo.check_clean()


def test_symbol_block_and_chart_marks(live):
    live.news = ([news_item(f"s{i}", f"Сбер {i}", i * 24, tickers=["SBER"]) for i in range(1, 8)]
                 + [news_item("g", "Только Газпром", 1, tickers=["GAZP"])])
    live.goto("", "#/symbol/SBER")
    page = live.page
    page.wait_for_selector("#sym-news .news-item", timeout=TIMEOUT)
    assert _titles(page, "#sym-news") == [f"Сбер {i}" for i in range(1, 6)]
    page.wait_for_selector("#sym-chart a.news-mark", timeout=TIMEOUT)
    labels = " ".join(page.locator("#sym-chart a.news-mark").evaluate_all("(a) => a.map((x) => x.getAttribute('aria-label'))"))
    assert "Сбер 1" in labels and "Газпром" not in labels
    page.locator("#sym-chart button[data-v=ALL]").click()
    page.wait_for_function("() => document.querySelectorAll('#sym-chart .news-marks').length === 1", timeout=TIMEOUT)
    live.check_clean()


def test_symbol_without_news_has_no_block(live):
    live.news = []
    live.goto("", "#/symbol/SBER")
    page = live.page
    page.wait_for_selector("#sym-chart canvas", timeout=TIMEOUT)
    page.wait_for_load_state("networkidle")
    page.wait_for_function(IDLE, timeout=TIMEOUT)
    assert page.locator("#sym-news").count() == 0 and page.locator(".news-mark").count() == 0
    live.check_clean()


def test_portfolio_news_only_open_positions(live):
    live.news = [news_item("s", "Про Сбер", 1, tickers=["SBER"]), news_item("l", "Про проданный фонд", 2, tickers=["LQDT"]),
                 news_item("n", "Без бумаг", 3)]
    live.goto("", "#/my")
    page = live.page
    _fill_portfolio(page)
    _tab(page, "manage")
    _add_tx(page, D_BUY, "SELL", "LQDT", str(LQDT_QTY), str(LQDT_PRICE))
    _tab(page, "overview")
    page.wait_for_selector(".my-news .news-item", timeout=TIMEOUT)
    assert _titles(page, ".my-news") == ["Про Сбер"]
    _tab(page, "assets")
    assert page.locator(".my-news").is_hidden()
    live.check_clean()
