"""Блог (web/js/page-blog.js, web/css/blog.css): каталог #/blog, статья #/blog/<slug>, фильтр темы в адресе, редирект #/learn,
безопасный body_html, плитки одной высоты. Данные — настоящий public/data/blog.json (собирает api), сети нет."""
from __future__ import annotations

import copy
import json

import pytest

from tests.test_web_smoke import ROOT, TIMEOUT, Session, browser, demo, server  # noqa: F401  (фикстуры)

BLOG = json.loads((ROOT / "public" / "data" / "blog.json").read_text(encoding="utf-8"))
POSTS = BLOG["posts"]
N = len(POSTS)
assert N == 13, N


def _open(s: Session, hash_: str = "#/blog"):
    s.goto("?demo=1", hash_)
    s.page.wait_for_selector("#blog-root .blog-card, #blog-root .post article, #blog-root article.post, #blog-root h1", timeout=TIMEOUT)
    return s.page


def _cards(page):
    page.wait_for_selector("#blog-root .blog-card", timeout=TIMEOUT)
    return page.locator("#blog-root .blog-card")


def _rects(page, sel):
    return page.evaluate("(s) => [...document.querySelectorAll(s)].map((e) => { const r = e.getBoundingClientRect(); return {l: r.left, t: r.top, r: r.right, b: r.bottom, h: r.height}; })", sel)


def test_catalog_has_13_cards_filters_and_menu(demo):
    page = _open(demo)
    assert demo.visible_panel() == ["panel-blog"] and page.title() == "Блог — FinServ"
    cards = _cards(page)
    assert cards.count() == N
    assert page.locator("#blog-root h1").inner_text() == "Блог"
    # пункт меню «Блог» подсвечен, остальные нет
    assert page.evaluate("() => [...document.querySelectorAll('[data-nav][aria-current=page]')].map((e) => e.dataset.nav)") == ["blog"]
    assert page.locator("#site-nav a[href='#/blog']").inner_text() == "Блог" and page.locator(".footer-col a[href='#/blog']").count() == 1
    # фильтры: «Все» + темы из данных; featured — только в «Все»
    btns = page.locator(".blog-filters button")
    assert btns.all_inner_texts() == ["Все"] + [t["label"] for t in BLOG["topics"]]
    assert page.locator(".blog-card.featured").count() == 1 and page.locator(".blog-card").first.get_attribute("class").endswith("featured")
    for t in BLOG["topics"]:
        page.get_by_role("button", name=t["label"], exact=True).click()
        want = [p for p in POSTS if p["topic"] == t["id"]]
        assert page.locator(".blog-card").count() == len(want) and want
        assert page.locator(".blog-card.featured").count() == 0
        assert page.get_by_role("button", name=t["label"], exact=True).get_attribute("aria-pressed") == "true"
        assert page.evaluate("() => location.hash") == f"#/blog?topic={t['id']}"   # состояние темы — в адресе
    page.get_by_role("button", name="Все", exact=True).click()
    assert page.locator(".blog-card").count() == N and page.evaluate("() => location.hash") == "#/blog"
    demo.check_clean()


def test_topic_in_address_is_applied_on_load_and_unknown_topic_ignored(demo):
    page = _open(demo, "#/blog?topic=bonds")
    n = len([p for p in POSTS if p["topic"] == "bonds"])
    assert _cards(page).count() == n
    assert page.get_by_role("button", name="Облигации", exact=True).get_attribute("aria-pressed") == "true"
    page.evaluate("() => { location.hash = '#/blog?topic=nonexistent'; }")
    page.wait_for_function(f"() => document.querySelectorAll('.blog-card').length === {N}", timeout=TIMEOUT)
    demo.check_clean()


@pytest.mark.parametrize("width", [1440, 1024, 768, 375])
def test_cards_equal_height_covers_load_no_overflow(browser, server, width):  # noqa: F811
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s)
        _cards(page)
        page.evaluate("() => document.querySelectorAll('.blog-card img').forEach((i) => { i.loading = 'eager'; })")
        page.wait_for_function("() => [...document.querySelectorAll('.blog-card img')].every((i) => i.complete)", timeout=TIMEOUT)
        imgs = page.evaluate("() => [...document.querySelectorAll('.blog-card img')].map((i) => [i.naturalWidth, i.alt, i.getAttribute('width'), i.getAttribute('height'), i.getAttribute('loading')])")
        assert len(imgs) == N and all(w > 0 for w, *_ in imgs), imgs
        assert [i[1] for i in imgs] == [p["title"] for p in sorted(POSTS, key=lambda p: not p["featured"])]   # alt = заголовок
        assert all(i[2] and i[3] for i in imgs)
        assert imgs[0][4] == "eager" or imgs[0][4] is None
        # обычные карточки (кроме крупной) — одной высоты
        hs = [r["h"] for r in _rects(page, ".blog-card:not(.featured)")]
        assert len(hs) == N - 1 and max(hs) - min(hs) <= 1, hs
        # текст не вылезает из карточек
        bad = page.evaluate("""() => [...document.querySelectorAll('.blog-card')].filter((c) => { const r = c.getBoundingClientRect();
            return [...c.querySelectorAll('.blog-title, .blog-desc, .blog-meta')].some((e) => e.getBoundingClientRect().right > r.right + 1 || e.scrollWidth > e.clientWidth + 1); }).length""")
        assert bad == 0
        assert page.evaluate("() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth") <= 0
        cols = len({round(r["l"]) for r in _rects(page, ".blog-card:not(.featured)")})
        assert cols == {1440: 3, 1024: 3, 768: 2, 375: 1}[width], cols
        s.check_clean()
    finally:
        s.close()


def test_article_opens_with_title_meta_sources_and_back(demo):
    page = _open(demo)
    _cards(page).nth(1).click()
    p = sorted(POSTS, key=lambda q: not q["featured"])[1]
    page.wait_for_function("(t) => document.querySelector('#blog-root h1')?.textContent === t", arg=p["title"], timeout=TIMEOUT)
    assert demo.hash() == f"#/blog/{p['slug']}" and page.title() == f"{p['title']} — FinServ"
    assert page.evaluate("() => document.activeElement?.tagName") == "H1", "фокус на заголовке статьи"
    assert page.locator(".blog-back").inner_text().strip().endswith("К блогу")
    assert p["topic_label"] in page.locator(".blog-meta").inner_text()
    assert page.locator(".post-body p").count() >= 1
    assert page.locator(".blog-sources h2").inner_text() == "Первичные источники"
    links = page.locator(".blog-sources a")
    assert links.count() == len([s for s in p["sources"] if s["url"]])
    for i in range(links.count()):
        assert links.nth(i).get_attribute("target") == "_blank" and "noopener" in links.nth(i).get_attribute("rel")
    if p.get("figures"):
        assert page.locator(".blog-figs > div").count() == len(p["figures"])
    assert page.locator(".blog-nav a").count() >= 1 and page.locator(".blog-art img").first.evaluate("(i) => i.complete && i.naturalWidth > 0")
    assert page.evaluate("() => [...document.querySelectorAll('[data-nav][aria-current=page]')].map((e) => e.dataset.nav)") == ["blog"]
    page.locator(".blog-back").click()
    page.wait_for_function("() => location.hash === '#/blog' && document.querySelectorAll('.blog-card').length > 0", timeout=TIMEOUT)
    assert page.title() == "Блог — FinServ"
    demo.check_clean()


def test_every_article_opens_without_errors(demo):
    page = _open(demo)
    for p in POSTS:
        page.evaluate("(h) => { location.hash = h; }", f"#/blog/{p['slug']}")
        page.wait_for_function("(t) => document.querySelector('#blog-root h1')?.textContent === t", arg=p["title"], timeout=TIMEOUT)
        assert page.locator("article.post").evaluate("(el, layout) => el.classList.contains('post-' + layout)", p["layout"])
        figures = page.locator(".post-body figure.bars, .post-body figure.trend, .post-body figure.comparison").all()
        assert figures
        for figure in figures:
            assert figure.locator("figcaption").inner_text().strip()
            if p["slug"] == "life-insurance":
                assert figure.locator("tbody tr").count() == 3
            else:
                assert figure.locator("canvas").evaluate("(c) => Chart.getChart(c).data.datasets[0].data.length") == figure.locator("tbody tr").count()
                figure.locator("summary").click()
                assert figure.locator("table").is_visible()
        if p["slug"] == "mdmg-2025":
            images = page.locator(".clinic-plates img")
            assert images.count() == 2
            for img in images.all():
                img.scroll_into_view_if_needed()
                assert img.evaluate("async i => { await i.decode(); return i.naturalWidth > 0; }")
        assert page.locator(".post-body").inner_text().strip()
        assert "undefined" not in page.locator("#blog-root").inner_text() and "null" not in page.locator("#blog-root").inner_text()
    demo.check_clean()


def test_source_without_url_is_plain_text_and_empty_date_has_no_dot(demo):
    data = copy.deepcopy(BLOG)
    data["posts"][0]["sources"] = [{"title": "Документ без ссылки", "url": None}, {"title": "Ссылка", "url": "https://example.com/a"}]
    data["posts"][0]["date_label"] = ""
    demo.page.route("**/public/data/blog.json", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(data)))
    page = _open(demo, f"#/blog/{data['posts'][0]['slug']}")
    page.wait_for_selector(".blog-sources li")
    assert page.locator(".blog-sources li").count() == 2 and page.locator(".blog-sources a").count() == 1
    assert "Документ без ссылки" in page.locator(".blog-sources").inner_text()
    assert page.locator(".blog-meta > span").count() == 1   # только тема
    demo.check_clean()


def test_unknown_slug_shows_not_found_with_link(demo):
    page = _open(demo, "#/blog/net-takoj-stati")
    page.wait_for_function("() => document.querySelector('#blog-root h1')?.textContent === 'Статья не найдена'", timeout=TIMEOUT)
    assert page.title() == "Статья не найдена — FinServ"
    page.locator("#blog-root a", has_text="Все материалы блога").click()
    page.wait_for_function("() => location.hash === '#/blog' && document.querySelectorAll('.blog-card').length > 0", timeout=TIMEOUT)
    demo.check_clean()


def test_learn_redirects_to_blog(demo):
    page = _open(demo, "#/learn")
    assert demo.hash() == "#/blog" and demo.visible_panel() == ["panel-blog"] and _cards(page).count() == N
    assert page.locator("#panel-stub").is_hidden()
    demo.check_clean()


def test_body_html_is_sanitized_on_client(demo):
    data = copy.deepcopy(BLOG)
    data["posts"][0]["body_html"] = ('<p onclick="window.__x=1">Текст <a href="javascript:window.__x=2">плохая</a> <a href="https://example.org/">внешняя</a> '
                                     '<a href="#/blog">своя</a></p><script>window.__x=3</script><style>body{display:none}</style>'
                                     '<iframe src="https://evil.example/"></iframe><img src="x" onerror="window.__x=4"><table><tr><td>1</td></tr></table>')
    data["posts"][0]["title"] = "<img src=x onerror=window.__x=5>Заголовок"
    demo.page.route("**/public/data/blog.json", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(data)))
    page = _open(demo, f"#/blog/{data['posts'][0]['slug']}")
    page.wait_for_selector(".post-body p")
    page.wait_for_timeout(500)
    body = page.locator(".post-body")
    assert body.locator("script, style, iframe").count() == 0
    assert body.evaluate("(e) => [...e.querySelectorAll('*')].every((n) => [...n.attributes].every((a) => !a.name.startsWith('on')))")
    hrefs = body.locator("a").evaluate_all("(es) => es.map((a) => a.getAttribute('href'))")
    assert not any((h or "").lower().startswith("javascript:") for h in hrefs), hrefs
    ext = body.locator("a[href^='https://example.org']")
    assert ext.get_attribute("target") == "_blank" and "noopener" in ext.get_attribute("rel") and "noreferrer" in ext.get_attribute("rel")
    assert body.locator("a[href='#/blog']").get_attribute("target") is None
    assert body.locator(".table-scroll table").count() == 1
    assert page.evaluate("() => window.__x") is None and page.evaluate("() => getComputedStyle(document.body).display") != "none"
    # заголовок — только текст
    assert page.locator("#blog-root h1").inner_text() == data["posts"][0]["title"] and page.locator("#blog-root h1 img").count() == 0
    demo.check_clean(allow=(r"/web/x$",))   # <img src="x"> из подмены остаётся картинкой без обработчика: 404 на «x» — единственное, что допускаем


def test_catalog_text_fields_are_plain_text(demo):
    data = copy.deepcopy(BLOG)
    data["posts"][1]["title"] = "<b>жирный</b> <img src=x onerror=window.__y=1>"
    data["posts"][1]["description"] = "<script>window.__y=2</script>описание"
    demo.page.route("**/public/data/blog.json", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(data)))
    page = _open(demo)
    _cards(page)
    page.wait_for_timeout(300)
    assert page.locator(".blog-card b, .blog-card script").count() == 0 and page.evaluate("() => window.__y") is None
    assert "<b>жирный</b>" in page.locator("#blog-root").inner_text()
    demo.check_clean()


def test_missing_blog_file_shows_message(demo):
    demo.page.route("**/public/data/blog.json", lambda r: r.fulfill(status=404, body=""))
    page = _open(demo)
    page.wait_for_selector("#blog-root .notice", timeout=TIMEOUT)
    assert "Блог сейчас недоступен" in page.locator("#blog-root").inner_text()
    demo.check_clean(allow=(r"404.*blog",))


@pytest.mark.parametrize("width", [1440, 375])
def test_article_no_horizontal_scroll(browser, server, width):  # noqa: F811
    s = Session(browser, server, live=False, width=width)
    try:
        page = _open(s, f"#/blog/{POSTS[0]['slug']}")
        page.wait_for_selector(".post-body p")
        assert page.evaluate("() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth") <= 0
        if width == 1440:
            w = page.evaluate("() => document.querySelector('.post-body').getBoundingClientRect().width")
            assert 700 <= w <= 780, w
        s.check_clean()
    finally:
        s.close()
