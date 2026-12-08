"""Новости на сайте (web/CONTRACT.md, «Новости»). news.json подменяется (Session.news), сети нет."""
from __future__ import annotations

from tests.test_web_my import _fill_portfolio, _add_tx, _tab, D_BUY, LQDT_QTY, LQDT_PRICE
from tests import iss_fake
from tests.test_web_smoke import (IDLE, TIMEOUT, _hover, _open_symbol, _price, _wait_price, browser, demo, live,  # noqa: F401
                                  news_item, server)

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


def _at(item, day, hour):
    return {**item, "time": f"{day}T{hour}:00:00+03:00"}


def test_symbol_block_and_chart_marks(live):
    days = iss_fake.ohlc("SBER").index
    day, other = str(days[-10].date()), str(days[-60].date())
    live.news = ([_at(news_item("b", XSS, tickers=["SBER"]), day, 14), _at(news_item("a", "Сбер раньше", tickers=["SBER"]), day, 12),
                  _at(news_item("o", "Сбер давно", tickers=["SBER"]), other, 12)]
                 + [_at(news_item("g", "Только Газпром", tickers=["GAZP"]), str(days[-30].date()), 12)])
    page = _open_symbol(live)
    page.wait_for_selector("#sym-news .news-item", timeout=TIMEOUT)
    assert _titles(page, "#sym-news") == [XSS, "Сбер раньше", "Сбер давно"]
    _wait_price(page, "d.markers === '2'")
    marks = page.evaluate("() => window.__lw.candles.markers().map((m) => [new Date(m.time * 1000).toISOString().slice(0, 10), m.text])")
    assert marks == [[other, "Н"], [day, "Н"]], "только новости Сбера, на свече своего дня"
    line = page.locator("#sym-chart .price-news")
    assert "наведите на свечу" in line.inner_text()
    _hover(page, len(days) - 10)
    page.wait_for_function("() => document.querySelector('#sym-chart .price-news').textContent.startsWith('Новость')", timeout=TIMEOUT)
    assert line.text_content() == f"Новость: {XSS} (и ещё 1)"
    assert page.evaluate("() => window.__xss") is None and page.locator("#sym-chart img[src='x']").count() == 0
    page.locator("#sym-chart button[data-v=ALL]").click()
    assert _price(page)["markers"] == "2"
    page.locator("#sym-chart button[data-v=line]").click()
    _wait_price(page, "d.kind === 'line' && d.markers === '2'")
    assert page.evaluate("() => [window.__lw.line.markers().length, window.__lw.candles.markers().length]") == [2, 0]
    page.locator("#sym-chart button[data-tf=h]").click()
    _wait_price(page, "d.tf === 'h' && d.count === '500'")
    hours = page.evaluate("() => window.__lw.line.markers().map((m) => new Date(m.time * 1000).toISOString().slice(0, 16))")
    assert hours == [f"{day}T12:00", f"{day}T14:00"], "на часовых — свеча своего часа; старше загруженных не показываем"
    live.check_clean()


def test_symbol_without_news_has_no_block(live):
    live.news = []
    page = _open_symbol(live, blocks=8)
    assert _price(page)["markers"] == "0"
    page.wait_for_load_state("networkidle")
    page.wait_for_function(IDLE, timeout=TIMEOUT)
    assert page.locator("#sym-news").count() == 0 and page.locator("#sym-chart .price-news").is_hidden()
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
