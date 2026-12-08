"""Веб: раздел «Индексы», полоса на главной, логотипы по правилу, ровная вёрстка (web/CONTRACT.md,
«Индексы, логотипы по правилу, ровная вёрстка»). Демо-режим, сеть заблокирована как в test_web_smoke.Session;
файлы public/data подменяются через page.route (позже зарегистрированный маршрут срабатывает раньше)."""
from __future__ import annotations

import base64
import json
import re
from urllib.parse import unquote

import pytest

from tests.test_web_smoke import (IDLE, TIMEOUT, Session, browser, demo, live, server)  # noqa: F401  (фикстуры)
from tests.test_web_smoke import ROOT
from tests import iss_fake

INDICES = json.loads((ROOT / "public" / "data" / "indices.json").read_text(encoding="utf-8"))
ITEMS = INDICES["items"]
CDN = "https://invest-brands.cdn-tinkoff.ru/"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")


def _json_route(page, name, body, status=200):
    page.route(f"**/public/data/{name}.json", lambda r: r.fulfill(
        status=status, content_type="application/json" if status == 200 else "text/plain",
        body=json.dumps(body, ensure_ascii=False) if status == 200 else "not found"))


def _cdn(page):
    """Логотипы Т-Банка отдаются заглушкой-PNG (сеть закрыта); возвращает список запрошенных адресов."""
    seen: list[str] = []
    page.route(CDN + "**", lambda r: (seen.append(r.request.url), r.fulfill(status=200, content_type="image/png", body=PNG))[1])
    return seen


def _open(demo, hash_):
    demo.goto("?demo=1", hash_)
    return demo.page


# группы раздела и их строки — по порядку (web/lib/indices-catalog.js)
GROUPS = {
    "index": [("shares", "Основные индексы акций", ["IMOEX", "RTSI", "MOEXBC", "MOEXBMI", "MCXSM"]),
              ("sectoral", "Отраслевые индексы акций", list(iss_fake.SECTOR_KEYS)),
              ("total_return", "Индексы акций полной доходности", ["MCFTR", "MCFTRR", "MEBCTR"]),
              ("thematic", "Тематические индексы акций", ["MOEX10", "MRBC", "MIPO", "MOEXINN", "MXSHAR"]),
              ("bonds", "Основные индексы облигаций", ["RGBI", "RGBITR", "RUABITR"]),
              ("bonds_state", "Индексы государственных облигаций", ["RUGBITR1Y", "RUGBITR3Y", "RUGBITR5Y", "RUGBITR5+", "RUGBITR10Y"]),
              ("bonds_corporate", "Индексы корпоративных облигаций", ["RUCBTRNS", "RUCBHYTR"]),
              ("bonds_municipal", "Индексы муниципальных облигаций", ["RUMBTRNS"]),
              ("bonds_retiring", "Индексы активов пенсионных накоплений", ["RUPCI", "RUPMI", "RUPAI"]),
              ("custom", "Заказные индексы", ["IRDIVTR"])],
    "indicator": [("mmix", "Денежный рынок", ["RUSFAR", "RUSFAR1W", "RUSFAR1M", "RUONIA"]),
                  ("metals", "Драгоценные металлы", ["GOLD_CBR", *iss_fake.METAL_KEYS])],
}
ROWS_JS = """(sel) => [...document.querySelectorAll(sel)].map((l) => ({
    key: l.querySelector('.ix-names small').textContent.split(' · ')[0],
    sub: l.querySelector('.ix-names small').textContent,
    parts: ['.ix-logos', '.ix-names', 'svg.mini', '.ix-num'].filter((s) => l.querySelector(s)).length,
    lines: l.querySelectorAll('svg.mini path').length,
    change: l.querySelector('.ix-num b').textContent.replace(/ /g, ' '),
    value: l.querySelector('.ix-num small').textContent.replace(/ /g, ' ')}))"""
NO_BAD = "(sel) => !/\\b(NaN|undefined|null|Infinity)\\b/.test(document.querySelector(sel).innerText)"


def _section(live, kind="index", group="shares"):
    """Живой раздел с нужными видом и группой; возвращает строки списка."""
    live.goto("", f"#/screener/indices?k={kind}&g={group}")
    page = live.page
    page.wait_for_selector("#indices-root .ix-list .ix-line", timeout=TIMEOUT)
    return {r["key"]: r for r in page.evaluate(ROWS_JS, "#indices-root .ix-line")}


def _row(page, key):
    return page.locator("#indices-root .ix-list details", has=page.locator(".ix-names small", has_text=re.compile(rf"^{re.escape(key)}( ·|$)")))


# ================================================================ #/screener/indices
def test_indices_page_demo_shows_message_without_iss(demo):
    page = _open(demo, "#/screener/indices")
    page.wait_for_selector("#indices-root .notice", timeout=TIMEOUT)
    assert demo.visible_panel() == ["panel-indices"]
    assert page.locator("a[data-nav=indices]").count() == 0, "пункта «Индексы» в верхнем меню больше нет"
    assert page.locator("#nav-sub-btn[aria-current=page]").count() == 1
    assert page.locator("#nav-screeners a").all_inner_texts() == ["Акции", "Фонды", "Облигации", "Вклады", "Индексы и индикаторы", "НПФ"]
    tabs = page.evaluate("() => [...document.querySelectorAll('#indices-root .scr-tab')].map((a) => [a.textContent, a.getAttribute('aria-current')])")
    assert tabs == [["Акции", None], ["Фонды", None], ["Облигации", None], ["Вклады", None], ["Индексы и индикаторы", "page"], ["НПФ", None]], tabs
    assert page.locator("#indices-root .panel-head h2").inner_text() == "Индексы и индикаторы"
    assert page.locator(".ix-kind").all_inner_texts() == ["Индексы", "Индикаторы"]
    assert page.locator(".ix-group").all_inner_texts() == [g[1] for g in GROUPS["index"]]
    assert "демо-режиме" in page.locator("#indices-root .notice").inner_text()
    assert page.locator("#indices-root .ix-line").count() == 0
    page.wait_for_timeout(300)
    demo.check_clean()   # в демо external == [] — ни одного запроса к ISS


def test_old_indices_route_redirects(demo):
    page = _open(demo, "#/indices")
    page.wait_for_selector("#indices-root .ix-kind", timeout=TIMEOUT)
    assert page.evaluate("() => location.hash").startswith("#/screener/indices")
    assert demo.visible_panel() == ["panel-indices"]
    demo.check_clean()


def test_indices_every_group_lists_uniform_rows(live):
    _section(live)
    page = live.page
    for kind, label in (("index", "Индексы"), ("indicator", "Индикаторы")):
        page.locator(".ix-kind", has_text=label).click()
        for gid, title, keys in GROUPS[kind]:
            page.get_by_role("button", name=title, exact=True).click()
            page.wait_for_function("([t, k]) => document.querySelector('.ix-title').textContent === t && "
                                   "[...document.querySelectorAll('#indices-root .ix-line .ix-names small')].map((e) => e.textContent.split(' · ')[0]).join() === k",
                                   arg=[title, ",".join(keys)], timeout=TIMEOUT)
            assert page.evaluate("() => location.hash") == f"#/screener/indices?k={kind}&g={gid}"
            assert page.locator(".ix-group[aria-pressed=true]").all_inner_texts() == [title]
            rows = page.evaluate(ROWS_JS, "#indices-root .ix-line")
            assert all(r["parts"] == 4 and r["lines"] >= 2 for r in rows), (gid, rows)
            assert page.evaluate(NO_BAD, "#indices-root"), gid
    live.check_clean()


def test_indices_rates_stopped_and_daily_values(live):
    """Ставки — в п. п.; остановленный расчёт — без изменения за день; металл — LASTTOPREVPRICE."""
    rows = _section(live, "indicator", "mmix")
    assert (rows["RUSFAR"]["change"], rows["RUSFAR"]["value"]) == ("−0,08 п. п.", "13,75 %"), rows["RUSFAR"]
    assert "п. п." not in rows["RUONIA"]["change"] and "%" in rows["RUONIA"]["change"]
    rows = _section(live, "indicator", "metals")
    assert (rows["GLDRUB_TOM"]["change"], rows["GLDRUB_TOM"]["value"]) == ("+0,50 %", "7 500,00"), rows["GLDRUB_TOM"]
    rows = _section(live, "index", "sectoral")
    d = iss_fake.STOPPED_DAY
    assert rows["MOEXTL"]["change"] == "—" and f"расчёт остановлен {d.day:02d}.{d.month:02d}.{d.year}" in rows["MOEXTL"]["sub"], rows["MOEXTL"]
    assert "остановлен" not in rows["MOEXOG"]["sub"] and rows["MOEXOG"]["change"] == "−1,20 %", rows["MOEXOG"]
    rows = _section(live, "index", "custom")
    assert rows["IRDIVTR"]["change"] == "−1,12 %", rows["IRDIVTR"]   # LASTVALUE = 0 → изменение к закрытию предыдущего дня
    live.check_clean()


def test_indices_row_expands_and_opens_symbol(live):
    _section(live)
    page = live.page
    row = _row(page, "IMOEX")
    row.locator("summary").click()
    row.locator(".ix-stats").wait_for(timeout=TIMEOUT)
    assert row.locator(".ix-body h4").all_inner_texts() == ["Динамика", "Структура", "Похожие фонды"]
    assert row.locator(".ix-stats small").all_inner_texts() == ["За день", "С начала года", "За год"]
    assert row.locator(".ix-body tbody tr").count() == 2 and "60,00 %" in row.locator(".ix-body tbody tr").first.inner_text().replace("\xa0", " ")
    funds = row.locator(".ix-funds a").evaluate_all("(es) => es.map((a) => a.getAttribute('href'))")
    assert 1 <= len(funds) <= 5 and all(f.startswith("#/symbol/") for f in funds), funds
    big = _row(page, "MOEXBMI")
    big.locator("summary").click()
    more = big.get_by_role("button", name="Показать ещё 5")
    big.locator(".ix-body tbody tr").first.wait_for(timeout=TIMEOUT)   # событие toggle асинхронное
    assert big.locator(".ix-body tbody tr").count() == 20
    more.click()
    assert big.locator(".ix-body tbody tr").count() == 25 and more.count() == 0
    row.get_by_role("link", name="Открыть страницу →").click()
    page.wait_for_function("() => location.hash === '#/symbol/IMOEX' && !document.querySelector('#panel-symbol').hidden", timeout=TIMEOUT)
    assert live.visible_panel() == ["panel-symbol"]
    live.check_clean()


def test_indicator_row_has_no_structure(live):
    _section(live, "indicator", "mmix")
    row = _row(live.page, "RUSFAR")
    assert row.locator(".ix-mark").inner_text() == "%" and row.locator(".asset-badge").count() == 0
    row.locator("summary").click()
    row.locator(".ix-stats").wait_for(timeout=TIMEOUT)
    assert "Структура" not in row.locator(".ix-body h4").all_inner_texts()
    assert all("п. п." in t for t in row.locator(".ix-stats b").all_inner_texts())
    live.check_clean()


def test_indices_hash_change_rerenders_and_buttons_keep_focus(live):
    _section(live)
    page = live.page
    page.evaluate("() => { location.hash = '#/screener/indices?k=indicator&g=metals'; }")
    page.wait_for_function("() => document.querySelector('.ix-title').textContent === 'Драгоценные металлы'", timeout=TIMEOUT)
    assert page.locator(".ix-kind[aria-pressed=true]").inner_text() == "Индикаторы"
    for label in ("Индексы", "Основные индексы облигаций"):
        page.get_by_role("button", name=label, exact=True).focus()
        page.keyboard.press("Enter")
        assert page.evaluate("() => [document.activeElement.textContent, document.activeElement.getAttribute('aria-pressed')]") == [label, "true"]
    page.wait_for_selector("#indices-root .ix-line", timeout=TIMEOUT)
    page.wait_for_load_state("networkidle")
    live.check_clean()


def test_indices_without_indices_file_still_lists_rows(live):
    _json_route(live.page, "indices", None, status=404)
    assert list(_section(live)) == GROUPS["index"][0][2]
    live.check_clean(allow=(r"404.*indices\.json",))


def test_indices_board_without_numbers_renders_dashes(live):
    body = {"securities": {"columns": ["SECID", "BOARDID", "NAME", "SHORTNAME"], "data": [["RUMBTRNS", "SNDX", "Муни", "Муни"]]},
            "marketdata": {"columns": ["SECID", "BOARDID", "CURRENTVALUE", "LASTCHANGEPRC", "TRADEDATE"], "data": []}}
    live.page.route("**/engines/stock/markets/index/securities.json*", lambda r: r.fulfill(json=body, headers={"Access-Control-Allow-Origin": "*"}))
    rows = _section(live, "index", "bonds_municipal")
    assert (rows["RUMBTRNS"]["change"], rows["RUMBTRNS"]["value"]) == ("—", "—"), rows
    assert live.page.evaluate(NO_BAD, "#indices-root")
    live.check_clean()


def test_indices_iss_unavailable(live):
    """Табло ISS не отвечает: у индексов — предупреждение; у металлов остаётся золото ЦБ из файла и пометка о неполном списке."""
    page = live.page
    page.route("https://iss.moex.com/**", lambda r: r.fulfill(status=503, body="", headers={"Access-Control-Allow-Origin": "*"}))
    live.goto("", "#/screener/indices")
    page.wait_for_selector("#indices-root .notice", timeout=TIMEOUT)
    assert "Котировки этой группы сейчас недоступны" in page.locator("#indices-root .notice").inner_text()
    assert page.locator("#indices-root .ix-line").count() == 0
    page.evaluate("() => { location.hash = '#/screener/indices?k=indicator&g=metals'; }")
    page.wait_for_selector("#indices-root .ix-line", timeout=TIMEOUT)
    assert [r["key"] for r in page.evaluate(ROWS_JS, "#indices-root .ix-line")] == ["GOLD_CBR"]
    assert "Часть котировок не загрузилась" in page.locator("#indices-root .notice").inner_text()
    assert not [e for e in live.errors if e.startswith("pageerror")], live.errors


# ================================================================ главная
HOME = {"#home-indices": ("index", ["IMOEX", "RTSI", "MOEXBC", "RGBITR", "RUCBTRNS"]),
        "#home-indicators": ("indicator", ["RUSFAR", "RUONIA", "GOLD_CBR", "GLDRUB_TOM", "SLVRUB_TOM"])}


def test_home_indices_and_indicators_lists(live):
    live.goto("")
    page = live.page
    for sel, (kind, keys) in HOME.items():
        page.wait_for_selector(f"{sel} a.ix-line", timeout=TIMEOUT)
        rows = page.evaluate(ROWS_JS, f"{sel} a.ix-line")
        assert [r["key"] for r in rows] == keys and all(r["parts"] == 4 for r in rows), (sel, rows)
    assert page.locator("#home-idx .rail, #home-idx .rail-btn").count() == 0
    more = page.locator("#home-idx a.more")
    assert more.inner_text().startswith("Все индексы") and more.get_attribute("href") == "#/screener/indices"
    assert page.evaluate("() => [document.querySelector('#home-idx').previousElementSibling.id, document.querySelector('#home-idx').nextElementSibling.id]") \
        == ["home-strategies", "home-corr-block"]
    live.check_clean()


@pytest.mark.parametrize("key,kind,group,title", [
    ("RGBITR", "index", "bonds", "Основные индексы облигаций"),
    ("IMOEX", "index", "shares", "Основные индексы акций"),
    ("GLDRUB_TOM", "indicator", "metals", "Драгоценные металлы"),
    ("RUSFAR", "indicator", "mmix", "Денежный рынок"),
])
def test_home_row_opens_its_kind_and_group(live, key, kind, group, title):
    live.goto("")
    page = live.page
    line = page.locator(f"a.ix-line[href='#/screener/indices?k={kind}&g={group}']", has_text=key).first
    line.click(timeout=TIMEOUT)
    page.wait_for_selector("#indices-root .ix-list .ix-line", timeout=TIMEOUT)
    assert live.visible_panel() == ["panel-indices"]
    assert page.locator(".ix-kind[aria-pressed=true]").inner_text() == {"index": "Индексы", "indicator": "Индикаторы"}[kind]
    assert page.locator(".ix-title").inner_text() == title and _row(page, key).count() == 1
    page.wait_for_load_state("networkidle")
    live.check_clean()


def test_home_popular_has_no_indices(demo):
    page = _open(demo, "")
    page.wait_for_selector("#home-popular a.pop-card", timeout=TIMEOUT)
    keys = page.evaluate("() => [...document.querySelectorAll('#home-popular .pop-key')].map((e) => e.textContent.trim())")
    index_keys = {i["key"] for i in ITEMS} | {"IMOEX", "MCFTR", "RGBITR"}
    assert keys and not (set(keys) & index_keys), keys
    chips = page.evaluate("() => [...document.querySelectorAll('#home-popular .chip-cls')].map((e) => e.textContent.trim())")
    assert "Индекс" not in chips, chips
    demo.check_clean()


# ================================================================ поиск
def test_search_index_suggestion_has_badge(demo):
    page = _open(demo, "")
    page.locator("#nav-search").fill("IMOEX")
    page.wait_for_selector(".search-list:not([hidden]) .search-opt", timeout=TIMEOUT)
    opt = page.locator(".search-opt", has_text="IMOEX").first
    badge = opt.locator(".so-cls.so-idx")
    assert badge.inner_text().startswith("Индекс")
    assert opt.locator("img").count() == 0 and opt.locator(".asset-badge.is-basket").count() == 1
    demo.check_clean()


# ================================================================ логотипы по правилу
def _scr(page, kind, query):
    page.evaluate(f"() => {{ location.hash = '#/screener/{kind}'; }}")
    page.wait_for_selector("#screener-root .scr-search input", timeout=TIMEOUT)
    page.locator("#screener-root .scr-search input").fill(query)
    page.wait_for_function("() => document.querySelectorAll('#screener-root tbody tr').length >= 1", timeout=TIMEOUT)


BADGE_JS = """(sel) => [...document.querySelectorAll(sel)].map((tr) => {
    const b = tr.querySelector('.asset-badge'); const img = b && b.querySelector('img');
    return {text: tr.innerText, badge: !!b, img: img ? img.getAttribute('src') : null,
            initials: b ? b.dataset.initials || null : null, title: b ? b.title : null,
            issuerImg: (tr.querySelector('.scr-issuer img') || {}).src || null,
            issuerText: (tr.querySelector('.scr-issuer') || {}).innerText || null,
            issuerInitials: (tr.querySelector('.scr-issuer .asset-badge') || {dataset: {}}).dataset.initials || null}; })"""


def test_screener_stocks_issuer_logo(demo):
    page = demo.page
    seen = _cdn(page)
    _json_route(page, "tinvest_shares", {"updated": "x", "source": "T-Invest API", "data": [
        {"ticker": "ZZLOGO", "name": "Эмитент с лого", "logo": "zzlogo.png", "logo_color": "#21a038", "brand": "Эмитент"},
        {"ticker": "ZZPLAIN", "name": "Эмитент без лого"}]})
    _open(demo, "#/screener/stocks")
    _scr(page, "stocks", "ZZ")
    rows = {r["text"].split()[0]: r for r in page.evaluate(BADGE_JS, "#screener-root tbody tr")}
    assert rows["ZZLOGO"]["img"] == CDN + "zzlogox160.png", rows["ZZLOGO"]
    assert rows["ZZPLAIN"]["img"] is None and rows["ZZPLAIN"]["initials"] == "ZZ", rows["ZZPLAIN"]
    assert CDN + "zzlogox160.png" in seen
    demo.check_clean()


def test_screener_bonds_issuer_logo(demo):
    page = demo.page
    _cdn(page)
    _json_route(page, "screener_bonds", {"updated": "2026-11-27", "data": [
        {"secid": "RUZZ001", "name": "Облигация с лого", "board": "TQCB", "yield": 0.15, "price_pct": 99},
        {"secid": "RUZZ002", "name": "Облигация без лого", "board": "TQOB", "yield": 0.14, "price_pct": 98}]})
    _json_route(page, "tinvest_bonds", {"updated": "x", "source": "T-Invest API", "data": [
        {"ticker": "RUZZ001", "isin": "RU1", "name": "Облигация с лого", "logo": "issuer1.png",
         "logo_color": "#123456", "brand": "Эмитент Один"}]})
    _open(demo, "#/screener/bonds")
    page.wait_for_selector("#screener-root tbody tr", timeout=TIMEOUT)
    rows = {r["text"].split()[0]: r for r in page.evaluate(BADGE_JS, "#screener-root tbody tr")}
    assert rows["RUZZ001"]["img"] == CDN + "issuer1x160.png" and rows["RUZZ001"]["title"] == "Эмитент Один", rows
    # у облигации без логотипа эмитента — значок-«купон» (ICONS.bond в logo.js), а не <img>
    assert rows["RUZZ002"]["img"] is None and rows["RUZZ002"]["badge"], rows["RUZZ002"]
    assert page.locator("#screener-root tbody tr", has_text="RUZZ002").locator(".asset-badge.is-icon svg").count() == 1
    demo.check_clean()


def _uk_json(page, funds, uk, bonds_issuer=None):
    _json_route(page, "uk_logos", {"updated": "x", "source": "t", "funds": funds, "uk": uk,
                                   "bonds_issuer": bonds_issuer or {}})


def _uk(logo=None, color=None, file=None):
    return {"logo": logo, "logo_color": color, "source": "table" if logo else None, "group": False, "file": file}


def _funds_routes(page):
    seen = _cdn(page)
    # иконки продуктов в tinvest_etfs РАЗНЫЕ — для фондов они не используются, только логотип УК
    _json_route(page, "tinvest_etfs", {"updated": "x", "source": "T-Invest API", "data": [
        {"ticker": "ZZFUND", "name": "Фонд 1", "logo": "product1.png", "logo_color": "#0a0a0a", "brand": "Продукт 1"},
        {"ticker": "ZZFUN2", "name": "Фонд 2", "logo": "product2.png", "logo_color": "#0b0b0b", "brand": "Продукт 2"},
        {"ticker": "ZZNOLG", "name": "Фонд без лого УК", "logo": "product3.png", "brand": "Продукт 3"}]})
    _json_route(page, "rusetfs_funds", {"updated": "x", "source": "RusETFs", "data": [
        {"ticker": t, "name": n, "issuer": u, "asset_class": "Акции", "commission_pct": 1.0}
        for t, n, u in (("ZZFUND", "Фонд 1", "Тест УК"), ("ZZFUN2", "Фонд 2", "Тест УК"), ("ZZNOLG", "Фонд без лого УК", "Безлогова Компания"))]})
    _uk_json(page, {"ZZFUND": "Тест УК", "ZZFUN2": "Тест УК", "ZZNOLG": "Безлогова Компания"},
             {"Тест УК": _uk("ukone.png", "#123456"), "Безлогова Компания": _uk()})
    return seen


def test_screener_funds_logo_is_management_company_logo(demo):
    page = demo.page
    seen = _funds_routes(page)
    _open(demo, "#/screener/funds")
    _scr(page, "funds", "ZZ")
    rows = {r["text"].split()[0]: r for r in page.evaluate(BADGE_JS, "#screener-root tbody tr")}
    a, a2, b = rows["ZZFUND"], rows["ZZFUN2"], rows["ZZNOLG"]
    assert a["img"] == a2["img"] == CDN + "ukonex160.png", (a, a2)       # у фондов одной УК один логотип
    assert a["issuerImg"] == a2["issuerImg"] == CDN + "ukonex160.png"
    assert a["title"] == "Тест УК" and "Тест УК" in a["issuerText"], a
    # УК без логотипа — монограмма УК («БК»), а не иконка продукта
    assert b["img"] is None and b["initials"] == "БК" and b["title"] == "Безлогова Компания", b
    assert b["issuerImg"] is None and b["issuerInitials"] == "БК", b
    assert not [u for u in seen if "product" in u], f"иконки продуктов фондов не должны запрашиваться: {seen}"
    demo.check_clean()


def test_uk_file_has_priority_over_cdn_logo(demo):
    """CONTRACT C: приоритет file -> CDN logo -> монограмма (uk[УК].file — путь относительно web/)."""
    page = demo.page
    _funds_routes(page)
    _uk_json(page, {"ZZFUND": "Тест УК", "ZZFUN2": "Тест УК", "ZZNOLG": "Безлогова Компания"},
             {"Тест УК": _uk("ukone.png", "#123456", file="img/uk/test-uk.png"),
              "Безлогова Компания": _uk(file="img/uk/bezlogova-kompaniya.svg")})
    served = []
    page.route("**/web/img/uk/*", lambda r: (served.append(r.request.url), r.fulfill(status=200, content_type="image/png", body=PNG))[1])
    _open(demo, "#/screener/funds")
    _scr(page, "funds", "ZZ")
    rows = {r["text"].split()[0]: r for r in page.evaluate(BADGE_JS, "#screener-root tbody tr")}
    assert (rows["ZZFUND"]["img"] or "").endswith("img/uk/test-uk.png"), rows["ZZFUND"]
    assert (rows["ZZNOLG"]["img"] or "").endswith("img/uk/bezlogova-kompaniya.svg"), rows["ZZNOLG"]


def test_uk_file_from_json_must_be_local_logo_path(demo):
    """uk_logos.json: file вне img/uk/*.svg|png (чужой URL) в src не попадает — откат к CDN-логотипу или монограмме."""
    page = demo.page
    _funds_routes(page)
    _uk_json(page, {"ZZFUND": "Тест УК", "ZZFUN2": "Тест УК", "ZZNOLG": "Безлогова Компания"},
             {"Тест УК": _uk("ukone.png", "#123456", file="https://evil/x"),
              "Безлогова Компания": _uk(file="//evil/x.png")})
    _open(demo, "#/screener/funds")
    _scr(page, "funds", "ZZ")
    rows = {r["text"].split()[0]: r for r in page.evaluate(BADGE_JS, "#screener-root tbody tr")}
    assert rows["ZZFUND"]["img"] == CDN + "ukonex160.png", rows["ZZFUND"]
    assert rows["ZZNOLG"]["img"] is None and rows["ZZNOLG"]["initials"] == "БК", rows["ZZNOLG"]
    assert not page.evaluate("() => [...document.images].some((i) => i.src.includes('evil'))")


# ================================================================ вёрстка
def _layout(browser, server, width):
    s = Session(browser, server, live=False, width=width)
    return s


def _bt_fields(page):
    return page.evaluate("""() => [...document.querySelectorAll('#bt-form .form-grid .field')].map((f) => {
        const r = f.getBoundingClientRect(); const c = f.querySelector('input, select').getBoundingClientRect();
        return {w: r.width, h: r.height, left: r.left, top: r.top, ch: c.height}; })""")


def test_backtest_params_grid_1440(browser, server):
    s = _layout(browser, server, 1440)
    try:
        s.goto("?demo=1", "#/tools/backtest")
        s.page.wait_for_selector("#bt-form .form-grid .field", timeout=TIMEOUT)
        f = _bt_fields(s.page)
        assert len(f) == 9
        assert max(x["w"] for x in f) - min(x["w"] for x in f) < 1, [x["w"] for x in f]
        assert all(abs(x["ch"] - 44) < 0.5 for x in f), [x["ch"] for x in f]
        assert max(x["h"] for x in f) - min(x["h"] for x in f) < 1, [x["h"] for x in f]
        assert len({round(x["left"]) for x in f}) == 3, "3 колонки на 1440"
        s.check_clean()
    finally:
        s.close()


def test_backtest_params_grid_390(browser, server):
    s = _layout(browser, server, 390)
    try:
        s.goto("?demo=1", "#/tools/backtest")
        s.page.wait_for_selector("#bt-form .form-grid .field", timeout=TIMEOUT)
        f = _bt_fields(s.page)
        assert len(f) == 9
        assert len({round(x["left"]) for x in f}) == 1, "одна колонка на 390"
        assert max(x["w"] for x in f) - min(x["w"] for x in f) < 1
        assert all(abs(x["ch"] - 44) < 0.5 for x in f)
        assert s.page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        s.check_clean()
    finally:
        s.close()


@pytest.mark.parametrize("width", [1440, 390])
def test_home_headings_left_aligned(browser, server, width):
    s = _layout(browser, server, width)
    try:
        s.goto("?demo=1")
        s.page.wait_for_selector("#home-indices li", timeout=TIMEOUT)
        info = s.page.evaluate("""() => {
            const vis = (e) => e.offsetParent !== null;
            const t = [...document.querySelectorAll('#panel-home .block-title')].filter(vis);
            const heads = [...document.querySelectorAll('#panel-home [class*="block-head"]')].filter(vis);
            return {titles: t.map((e) => ({id: e.id, align: getComputedStyle(e).textAlign, left: e.getBoundingClientRect().left})),
                    heads: heads.map((e) => ({cls: e.className, align: getComputedStyle(e).textAlign}))}; }""")
        assert len(info["titles"]) >= 5 and info["heads"]
        assert all(x["align"] in ("left", "start") for x in info["titles"] + info["heads"]), info
        lefts = [round(x["left"]) for x in info["titles"]]
        assert max(lefts) - min(lefts) <= 1, f"заголовки секций не на одной вертикали: {info['titles']}"
        s.check_clean()
    finally:
        s.close()


@pytest.mark.parametrize("kind,group,key", [("index", "bonds_retiring", "RUPCI"), ("indicator", "mmix", "RUONIA")])
def test_indices_no_horizontal_scroll_375(browser, server, kind, group, key):
    s = Session(browser, server, live=True, width=375)
    try:
        _section(s, kind, group)
        row = _row(s.page, key)
        row.locator("summary").click()
        row.locator(".ix-stats").wait_for(timeout=TIMEOUT)
        assert s.page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), \
            s.page.evaluate("() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]")
        w = s.page.evaluate("() => [...document.querySelectorAll('#indices-root .ix-line')].map((c) => c.getBoundingClientRect().right)")
        assert max(w) <= 375
        s.check_clean()
    finally:
        s.close()


def _bond_logo_routes(page):
    seen = _cdn(page)
    _json_route(page, "tinvest_bonds", {"updated": "x", "source": "T-Invest API", "data": [
        {"ticker": "SU26238RMFS4", "isin": "RU000A1038V6", "name": "ОФЗ 26238", "logo": "minfin.png", "brand": "Минфин"}]})
    return seen


def test_home_popular_bond_issuer_logo(demo):
    page = demo.page
    seen = _bond_logo_routes(page)
    _open(demo, "")
    page.wait_for_selector("#home-popular a.pop-card", timeout=TIMEOUT)
    src = f"{CDN}minfinx160.png"
    page.wait_for_function("(s) => !!document.querySelector(`#home-popular a[href*=SU26238RMFS4] img[src='${s}']`)", arg=src, timeout=TIMEOUT)
    # логотипы грузятся лениво (loading=lazy): блок «Популярные» теперь ниже первого экрана — подвести его в поле зрения
    page.locator("#home-popular a[href*=SU26238RMFS4]").scroll_into_view_if_needed()
    page.wait_for_function("() => [...document.querySelectorAll('#home-popular a[href*=SU26238RMFS4] img')].every((i) => i.complete)", timeout=TIMEOUT)
    assert seen.count(src) >= 1
    demo.check_clean()


def test_search_bond_suggestion_has_issuer_logo(demo):
    page = demo.page
    _bond_logo_routes(page)
    _open(demo, "")
    page.locator("#nav-search").fill("SU26238")
    page.wait_for_selector(".search-list:not([hidden]) .search-opt", timeout=TIMEOUT)
    page.wait_for_function("(s) => !!document.querySelector(`.search-opt img[src='${s}']`)", arg=f"{CDN}minfinx160.png", timeout=TIMEOUT)
    demo.check_clean()


def test_bond_logo_joined_by_isin(demo):
    page = demo.page
    _cdn(page)
    _json_route(page, "screener_bonds", {"updated": "x", "data": [
        {"secid": "RUZZ777", "name": "Облигация", "board": "TQCB", "yield": 0.15, "price_pct": 99}]})
    _json_route(page, "tinvest_bonds", {"updated": "x", "source": "T-Invest API", "data": [
        {"ticker": "OTHER", "isin": "RUZZ777", "name": "Облигация", "logo": "byisin.png", "brand": "По ISIN"}]})
    _open(demo, "#/screener/bonds")
    page.wait_for_selector("#screener-root tbody tr", timeout=TIMEOUT)
    assert page.locator("#screener-root tbody tr img").first.get_attribute("src") == f"{CDN}byisinx160.png"
    demo.check_clean()


def test_bond_logo_falls_back_to_issuer_from_uk_logos_and_tinvest_wins(demo):
    """Облигация: tinvest_bonds, затем uk_logos.bonds_issuer, иначе значок-купон."""
    page = demo.page
    _cdn(page)
    _json_route(page, "screener_bonds", {"updated": "x", "data": [
        {"secid": "RUZZ001", "name": "Эмитент 1-01", "board": "TQCB", "yield": 0.15, "price_pct": 99},
        {"secid": "RUZZ002", "name": "Эмитент 1-02", "board": "TQCB", "yield": 0.15, "price_pct": 99},
        {"secid": "RUZZ003", "name": "Другой 1-01", "board": "TQCB", "yield": 0.15, "price_pct": 99}]})
    _json_route(page, "tinvest_bonds", {"updated": "x", "source": "T-Invest API", "data": [
        {"ticker": "RUZZ001", "isin": "RU1", "name": "Эмитент 1-01", "logo": "own.png", "brand": "Эмитент"}]})
    _uk_json(page, {}, {}, {"RUZZ001": {"logo": "issuer.png", "logo_color": "#010203"},
                            "RUZZ002": {"logo": "issuer.png", "logo_color": "#010203"}})
    _open(demo, "#/screener/bonds")
    page.wait_for_selector("#screener-root tbody tr", timeout=TIMEOUT)
    rows = {r["text"].split()[0]: r for r in page.evaluate(BADGE_JS, "#screener-root tbody tr")}
    assert rows["RUZZ001"]["img"] == CDN + "ownx160.png", rows["RUZZ001"]       # tinvest_bonds приоритетнее
    assert rows["RUZZ002"]["img"] == CDN + "issuerx160.png", rows["RUZZ002"]    # запасной — bonds_issuer
    assert rows["RUZZ003"]["img"] is None and rows["RUZZ003"]["badge"], rows["RUZZ003"]
    demo.check_clean()


def test_bonds_file_requested_once_per_session(demo):
    page = demo.page
    reqs = []
    page.on("request", lambda r: reqs.append(r.url) if r.url.endswith("/tinvest_bonds.json") else None)
    _open(demo, "")
    page.wait_for_selector("#home-popular a.pop-card", timeout=TIMEOUT)
    page.locator("#nav-search").fill("SU26238")
    page.wait_for_selector(".search-list:not([hidden]) .search-opt", timeout=TIMEOUT)
    page.wait_for_timeout(300)
    assert len(reqs) == 1, reqs
    demo.check_clean()
