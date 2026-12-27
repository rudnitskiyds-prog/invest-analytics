"""Новости на сайте (web/CONTRACT.md, «Новости»). news.json подменяется (Session.news), сети нет."""
from __future__ import annotations

import pytest

from tests.test_web_my import _fill_portfolio, _add_tx, _tab, D_BUY, LQDT_QTY, LQDT_PRICE
from tests import iss_fake
from tests.test_web_smoke import (IDLE, Session, TIMEOUT, _hover, _open_symbol, _price, _wait_price, browser, demo, live,  # noqa: F401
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
    # контракт «Новости»: название канала-агрегатора не показывается нигде (раньше мета содержала «MarketTwits»)
    assert not any("MarketTwits" in t for t in page.locator("#news-root .news-meta").all_inner_texts())
    page.locator(".news-more").click()
    assert len(_titles(page, "#news-root")) == 25
    page.locator(".news-more").click()
    assert len(_titles(page, "#news-root")) == 31 and page.locator(".news-more").is_hidden()  # запись с javascript: теперь показывается без ссылки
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


def test_home_block_newest_first_max_five(demo):
    demo.news = ([news_item(f"n{i}", f"Обычная {i}", i) for i in range(1, 7)]
                 + [news_item("imp", "Важная и старая", 40, important=True),
                    news_item("old", "Важная старше двух суток", 50, important=True)])
    demo.goto("?demo=1")
    page = demo.page
    page.wait_for_selector("#home-news .news-item", timeout=TIMEOUT)
    assert _titles(page, "#home-news") == ["Обычная 1", "Обычная 2", "Обычная 3", "Обычная 4", "Обычная 5"]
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


# ---------------------------------------------------------------- отредактированные записи (CONTRACT.md, «Новости»)

WHY = "Это может быть связано с ростом прибыли банка."
LONG = "Совет директоров обсудил дивиденды и планы на следующий год. " * 12


def edited(id_, title, hours=1, **kw):
    return news_item(id_, title, hours, **{"edited": True, "merged": 1, "url": None, "source": None,
                                           "text": "Первый абзац.\nВторой абзац.", "why": WHY, **kw})


def test_edited_card_title_paragraphs_no_why_no_channel(demo):
    demo.news = [edited("e1", "Сбербанк рекомендовал дивиденды", origin_url="https://example.org/src", tickers=["SBER"])]
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    item = page.locator("#news-root .news-item")
    assert item.locator(".news-title").inner_text() == "Сбербанк рекомендовал дивиденды"
    assert item.locator(".news-title a").count() == 0, "заголовок без ссылки"
    assert item.locator(".news-body").inner_text() == "Первый абзац.\nВторой абзац."
    assert page.locator(".news-why").count() == 0 and "Что за этим может стоять" not in page.locator("body").inner_text()
    assert page.locator("#news-root a[href*='t.me']").count() == 0
    assert item.locator(".news-meta a").get_attribute("href") == "https://example.org/src"
    assert "MarketTwits" not in page.locator("#panel-news").inner_text()
    demo.check_clean()


def test_no_source_label_when_source_missing(demo):
    demo.news = [news_item("n1", "Запись без источника", 1, url=None, source=None, edited=False)]
    for hash_, root in (("#/news", "#news-root"), ("#/", "#home-news")):
        demo.goto("?demo=1", hash_)
        demo.page.wait_for_selector(f"{root} .news-item", timeout=TIMEOUT)
        assert "источник не указан" not in demo.page.locator("body").inner_text()
    assert "·" not in demo.page.locator("#home-news .news-meta").inner_text()
    demo.check_clean()


def test_edited_without_why_has_no_block(demo):
    demo.news = [{**edited("e1", "Заголовок"), "why": None, "text": ""}]
    demo.goto("?demo=1", "#/news")
    demo.page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert demo.page.locator(".news-why, .news-body").count() == 0
    demo.check_clean()


def test_old_entry_works_but_channel_name_hidden(demo):
    demo.news = [news_item("old", "Первая строка поста\nВторая строка поста", 1, tickers=["SBER"])]   # source MarketTwits, url t.me
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert page.locator("#news-root .news-title").inner_text() == "Первая строка поста"
    assert page.locator("#news-root .news-title a").get_attribute("href") == "https://t.me/markettwits/old"
    assert page.locator("#news-root .news-body").inner_text() == "Вторая строка поста"
    assert page.locator(".news-why").count() == 0
    assert "MarketTwits" not in page.locator("#panel-news").inner_text()
    demo.goto("?demo=1", "#/")
    page.wait_for_selector("#home-news .news-item", timeout=TIMEOUT)
    assert "MarketTwits" not in page.locator("body").inner_text()
    demo.check_clean()


def test_other_source_still_shown(demo):
    demo.news = [news_item("c", "Решение по ставке", 1, source="Банк России", url="https://cbr.ru/x")]
    demo.goto("?demo=1", "#/news")
    demo.page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert "Банк России" in demo.page.locator("#news-root .news-meta").inner_text()


def test_home_clamps_text_and_hides_why(demo):
    demo.news = [{**edited("e1", "Длинный заголовок " * 20), "text": LONG}]
    demo.goto("?demo=1")
    page = demo.page
    page.wait_for_selector("#home-news .news-item", timeout=TIMEOUT)
    assert page.locator("#home-news .news-why").count() == 0 and page.locator("#home-news .news-lead").count() == 0
    clamp = page.evaluate("""() => {
        const b = document.querySelector('#home-news .news-body'), t = document.querySelector('#home-news .news-title');
        const lh = (e) => parseFloat(getComputedStyle(e).lineHeight);
        return {body: [b.clientHeight / lh(b), b.scrollHeight > b.clientHeight + 1, getComputedStyle(b).webkitLineClamp],
                title: [t.clientHeight / lh(t), t.scrollHeight > t.clientHeight + 1]};}""")
    assert clamp["body"][2] == "3" and round(clamp["body"][0]) <= 3 and clamp["body"][1], "текст урезан до 3 строк"
    assert round(clamp["title"][0]) <= 3 and clamp["title"][1]
    page.goto(f"{demo.server}/web/?demo=1#/news")
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert page.locator(".news-why").count() == 0 and "Что за этим может стоять" not in page.locator("body").inner_text()
    demo.check_clean()


def test_edited_xss_is_text(demo):
    demo.news = [edited("x", XSS, text=XSS, why=XSS)]
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert page.locator(".news-why").count() == 0 and page.locator(".news-body").inner_text() == XSS
    assert page.evaluate("() => window.__xss") is None and page.locator("#news-root img[src='x']").count() == 0
    demo.check_clean()


@pytest.mark.parametrize("width", [360, 320])
def test_long_word_no_horizontal_scroll(browser, server, width):
    word = "Сверхдлинноеслово" * 12
    s = Session(browser, server, live=False, width=width)
    try:
        s.news = [edited("w", word, text=word, why=word, origin_url="https://example.org/" + "a" * 200)]
        for hash_, root in (("#/news", "#news-root"), ("#/", "#home-news")):
            s.goto("?demo=1", hash_)
            s.page.wait_for_selector(f"{root} .news-item", timeout=TIMEOUT)
            over = s.page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
            assert over <= 0, f"{hash_}: горизонтальная прокрутка на {width}px (+{over}px)"
        s.check_clean()
    finally:
        s.close()


def test_entries_without_url_and_not_edited_are_shown(demo):
    demo.news = [news_item("n1", "Запись без ссылки", 1, url=None, source=None, edited=False),
                 news_item("n2", "Запись с опасной ссылкой", 2, url="javascript:window.__xss=1", source=None, edited=False)]
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert page.locator("#news-root .news-title").all_inner_texts() == ["Запись без ссылки", "Запись с опасной ссылкой"]
    assert page.locator("#news-root .news-title a").count() == 0 and page.locator("#news-root a[href^='javascript']").count() == 0
    assert page.evaluate("() => window.__xss") is None
    demo.check_clean()


# ---------------------------------------------------------------- ссылка на новость, закрепление, ссылки на индексы и тикеры

REFS = "Индекс RGBI вырос, а MCFTR снизился; SBER и SBERP торгуются, rgbi и XRGBI — не ссылки."


def _refs(page, root):
    return page.locator(f"{root} a.news-ref").evaluate_all("(a) => a.map((x) => [x.textContent, x.getAttribute('href')])")


def test_home_plate_is_link_to_news_id_with_readmore_and_no_nested_links(demo):
    demo.news = [edited("e1", "Сбербанк и RGBI", text=REFS, tickers=["SBER"], origin_url="https://example.org/src"),
                 news_item("n2", "Старая запись", 2)]
    demo.goto("?demo=1")
    page = demo.page
    page.wait_for_selector("#home-news .news-item", timeout=TIMEOUT)
    first = page.locator("#home-news .news-item").first
    assert first.locator(".news-title a.news-open").get_attribute("href") == "#/news?id=e1"
    assert first.locator(".news-readmore").inner_text() == "Читать далее →"
    assert page.locator("#home-news .news-readmore").count() == 2, "подпись у каждой плашки"
    assert page.locator("#home-news a.news-ref").count() == 0, "индексы и тикеры на главной не ссылки"
    assert first.locator(".news-title a, .news-body a").count() == 1
    assert "RGBI" in first.locator(".news-body").inner_text(), "текст остался текстом"
    first.locator("a.news-open").click()
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert demo.hash() == "#/news?id=e1" and demo.visible_panel() == ["panel-news"]
    demo.check_clean()


def _feed(**first):
    return ([news_item(f"r{i}", f"Ставка {i}", i, topic="rate") for i in range(1, 4)]
            + [news_item("t", "Нужная старая", 30, topic="bonds", **first)]
            + [news_item(f"c{i}", f"Компания {i}", i + 3, topic="companies") for i in range(1, 4)])


def test_news_id_pins_record_first_and_topic_does_not_hide_it(demo):
    demo.news = _feed()
    demo.goto("?demo=1", "#/news?id=t")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert _titles(page, "#news-root")[0] == "Нужная старая" and len(_titles(page, "#news-root")) == 7
    assert page.locator("#news-root .news-pinned").count() == 1
    assert page.locator("#news-root .news-item").first.get_attribute("data-id") == "t"
    assert "news-lead" in page.locator("#news-root .news-item").first.get_attribute("class"), "крупно"
    assert page.locator("#news-root .news-pinned").evaluate("(e) => getComputedStyle(e).borderTopWidth") != "0px", "с рамкой"
    # фильтр темы другой темы запись не скрывает
    demo.goto("?demo=1", "#/news?id=t&topic=rate")
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert _titles(page, "#news-root") == ["Нужная старая", "Ставка 1", "Ставка 2", "Ставка 3"]
    assert page.locator("#news-root .news-pinned").count() == 1
    # клик по вкладке темы снимает id
    page.get_by_role("button", name="Компании").click()
    page.wait_for_function("() => document.querySelectorAll('#news-root .news-item').length === 3", timeout=TIMEOUT)
    assert "id=" not in demo.hash() and "topic=companies" in demo.hash()
    assert page.locator("#news-root .news-pinned").count() == 0
    demo.check_clean()


def test_news_unknown_id_is_plain_feed(demo):
    demo.news = _feed()
    demo.goto("?demo=1", "#/news?id=nope")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert page.locator("#news-root .news-pinned").count() == 0
    assert _titles(page, "#news-root")[:3] == ["Ставка 1", "Ставка 2", "Ставка 3"] and len(_titles(page, "#news-root")) == 7
    demo.check_clean()


def test_news_full_view_links_indices_and_tickers(demo):
    demo.news = [edited("e1", "Рынок облигаций и SBER", text=REFS, tickers=["SBER"])]
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert _refs(page, "#news-root") == [["SBER", "#/symbol/SBER"], ["RGBI", "#/symbol/RGBI"], ["MCFTR", "#/symbol/MCFTR"],
                                          ["SBER", "#/symbol/SBER"]]
    assert page.locator("#news-root .news-body").inner_text() == REFS, "текст не изменился"
    page.locator("#news-root .news-body a.news-ref", has_text="RGBI").click()
    page.wait_for_function("() => location.hash === '#/symbol/RGBI'", timeout=TIMEOUT)
    demo.check_clean(allow=[r"RGBI"])


def test_news_links_without_edited_title_when_title_has_ticker(demo):
    demo.news = [edited("e1", "RGBI и MCFTR", text="", tickers=[])]
    demo.goto("?demo=1", "#/news")
    demo.page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert _refs(demo.page, "#news-root .news-title") == [["RGBI", "#/symbol/RGBI"], ["MCFTR", "#/symbol/MCFTR"]]
    demo.check_clean()


def test_news_linkify_is_safe_against_markup(demo):
    evil = '<img src=x onerror="window.__xss=1"> RGBI <b>жирный</b>'
    demo.news = [edited("x", evil, text=evil, tickers=["<b>x</b>", 'SBER" onclick="window.__xss=2'])]
    demo.goto("?demo=1", "#/news")
    page = demo.page
    page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
    assert page.locator("#news-root img[src='x'], #news-root .news-text img, #news-root .news-text b").count() == 0
    assert page.evaluate("() => window.__xss") is None
    assert _refs(page, "#news-root") == [["RGBI", "#/symbol/RGBI"], ["RGBI", "#/symbol/RGBI"]], "только индекс, чужие «тикеры» отброшены"
    assert page.locator("#news-root [onclick]").count() == 0
    assert page.locator("#news-root .news-body").inner_text() == evil
    demo.check_clean()


def test_symbol_card_news_links_indices(live):
    live.news = [edited("s", "Сбер и RGBI", text="RGBI снижается, MCFTR растёт", tickers=["SBER"])]
    page = _open_symbol(live)
    page.wait_for_selector("#sym-news .news-item", timeout=TIMEOUT)
    assert _refs(page, "#sym-news") == [["RGBI", "#/symbol/RGBI"], ["RGBI", "#/symbol/RGBI"], ["MCFTR", "#/symbol/MCFTR"]]
    live.check_clean()


def test_news_gone_notice_only_for_unknown_id(demo):
    demo.news = _feed()
    page = demo.page
    for hash_, shown in (("#/news?id=nope", True), ("#/news?id=t", False), ("#/news", False)):
        demo.goto("?demo=1", hash_)
        page.wait_for_selector("#news-root .news-item", timeout=TIMEOUT)
        note = page.get_by_role("status").filter(has_text="Эта новость больше не доступна. Показаны последние.")
        assert note.count() == (1 if shown else 0), hash_
    demo.check_clean()


def test_home_plate_shows_outline_on_focus_within(demo):
    demo.news = [news_item("n1", "Обычная запись", 1)]
    demo.goto("?demo=1")
    page = demo.page
    page.wait_for_selector("#home-news .news-item", timeout=TIMEOUT)
    plate = page.locator("#home-news .news-clamp").first
    assert plate.evaluate("(e) => getComputedStyle(e).outlineStyle") == "none"
    page.locator("#home-news a.news-open").first.focus()
    assert plate.evaluate("(e) => [getComputedStyle(e).outlineStyle, getComputedStyle(e).outlineWidth]") == ["solid", "2px"]
    demo.check_clean()


def test_funds_screener_news(demo):
    def fund(i, title, logo, hours):
        return news_item(i, title, hours, logo=logo, text="Полный текст новости\n\n✅\u2002Фонд А\n\n🟦\u2002TER = 2%.")
    demo.fund_news = [fund("a", XSS, "cbr", 1), fund("b", "УК «Первая» открыла фонд", "uk:Первая", 2),
                      fund("c", "Мосбиржа", "moex", 3), fund("d", "Чужой ключ", "../../x", 4)]
    demo.goto("?demo=1", "#/screener/funds")
    page = demo.page
    page.wait_for_selector(".fund-news li", timeout=TIMEOUT)
    assert page.locator(".fund-news summary").all_inner_texts() == [XSS, "УК «Первая» открыла фонд", "Мосбиржа", "Чужой ключ"]
    assert page.locator(".fund-news summary img[src='img/news-src/cbr.png']").count() == 1
    assert page.locator(".fund-news summary img[src='img/news-src/fund.svg']").count() == 1
    assert page.locator(".fund-news summary .asset-badge").count() == 2
    assert not page.locator(".fund-news-body").first.is_visible(), "в ленте только заголовок"
    page.locator(".fund-news summary").nth(1).click()
    body = page.locator(".fund-news-body").nth(1)
    assert body.is_visible()
    assert body.locator(".fn-head").inner_text() == "Фонд А" and body.locator(".fn-li").inner_text() == "TER = 2%."
    assert not any(e in body.inner_text() for e in "✅🟦"), "эмодзи-маркеры заменены своими"
    assert page.evaluate("() => window.__xss") is None
    page.locator(".scr-tab", has_text="Акции").click()
    page.wait_for_selector(".scr-tab[aria-current=page]:has-text('Акции')", timeout=TIMEOUT)
    page.wait_for_function("() => !document.querySelector('.fund-news')", timeout=TIMEOUT)
    demo.check_clean()


def test_funds_screener_without_news_file(demo):
    demo.fund_news = None
    demo.goto("?demo=1", "#/screener/funds")
    page = demo.page
    page.wait_for_selector(".scr-table", timeout=TIMEOUT)
    page.wait_for_load_state("networkidle")
    assert page.locator(".fund-news").is_hidden()
    demo.check_clean(allow=[r"fund_news\.json"])
