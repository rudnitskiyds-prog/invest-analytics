"""Веб: витрина вкладов #/screener/deposits (web/CONTRACT.md, «Вклады»). Демо-режим, сеть заблокирована как в
test_web_smoke.Session; public/data/deposits.json подменяется через page.route (позже зарегистрированный
маршрут срабатывает раньше). Пропускается без playwright/chromium."""
from __future__ import annotations

import json
import re
from urllib.parse import urlparse

from tests.test_web_smoke import (BAD_TEXT, CDN_HOST, IDLE, PNG_1X1, ROOT, TIMEOUT, Session, browser, demo, server)  # noqa: F401  (фикстуры)

TABLE = "#deposits-root table.dep-table"

ROW = {
    "id": "bank-test-start-181", "bank": "Банк Тест", "bank_inn": None, "bank_logo": None, "name": "Старт",
    "term_days": 181, "rate": 0.16, "rate_min": None, "amount_min": 10000, "amount_max": None,
    "capitalization": "monthly", "payout": None, "replenish": True, "withdraw": False, "early_close": "reduced",
    "online": True, "new_clients_only": False, "conditions": [],
    "sources": [{"id": "banki", "url": "https://www.banki.ru/products/deposits/deposit/1/", "rate": 0.16}],
    "rate_mismatch": False,
}
PAYLOAD = {
    "updated": "2026-11-30T06:00:00+03:00", "region": "Москва",
    "sources": [
        {"id": "sravni", "name": "Сравни", "url": "https://www.sravni.ru/vklady/", "ok": True, "count": 0,
         "updated": "2026-11-30T06:00:00+03:00", "error": None},
        {"id": "banki", "name": "Банки.ру", "url": "https://www.banki.ru/products/deposits/", "ok": True, "count": 2,
         "updated": "2026-11-30T06:00:00+03:00", "error": None},
        {"id": "finuslugi", "name": "Финуслуги", "url": "https://finuslugi.ru/vklady", "ok": False, "count": 0,
         "updated": "2026-11-28T06:00:00+03:00", "error": "DepositsSourceError: HTTP 503"},
    ],
    "data": [ROW, {**ROW, "id": "bank-test-start-91", "term_days": 91, "rate": 0.15, "capitalization": "none",
                   "payout": "end"}],
}


def _route(page, status=200, body=None):
    page.route("**/public/data/deposits.json", lambda r: r.fulfill(
        status=status, content_type="application/json" if status == 200 else "text/plain",
        body=json.dumps(body, ensure_ascii=False) if status == 200 else "not found"))


def _logos(page):
    """Логотипы банков (bank_logo — внешние CDN агрегаторов) отдаются заглушкой 1x1, сети нет; возвращает адреса."""
    seen: list[str] = []
    is_logo = lambda url: urlparse(url).hostname not in ("127.0.0.1", "localhost", CDN_HOST) and \
        bool(re.search(r"\.(svg|png|jpe?g|webp)(\?|$)", url))  # noqa: E731
    page.route(is_logo, lambda r: (seen.append(r.request.url), r.fulfill(status=200, content_type="image/png", body=PNG_1X1))[1])
    return seen


def _open(demo):
    demo.goto("?demo=1", "#/screener/deposits")
    page = demo.page
    page.wait_for_selector(f"{TABLE} tbody tr", timeout=TIMEOUT)
    page.wait_for_function(IDLE, timeout=TIMEOUT)
    return page


def _tabs(page):
    return page.evaluate("() => [...document.querySelectorAll('#deposits-root .scr-tab')]"
                         ".map((a) => [a.textContent, a.getAttribute('aria-current')])")


def test_deposits_page_opens_with_table_and_tab(demo):
    logos = _logos(demo.page)
    page = _open(demo)
    assert demo.visible_panel() == ["panel-deposits"]
    assert page.locator("#deposits-root h2").inner_text() == "Вклады"
    assert _tabs(page) == [["Акции", None], ["Эмитенты", None], ["Фонды", None], ["Облигации", None], ["Вклады", "page"],
                           ["Индексы и индикаторы", None], ["НПФ", None]]
    assert "Вклады" in page.locator("#nav-screeners a").all_inner_texts()
    assert page.locator(f"{TABLE} tbody tr").count() > 0
    assert page.locator("#deposits-root .notice-error, #deposits-root [role=alert]").count() == 0
    assert not BAD_TEXT.search(page.locator(f"{TABLE} tbody").inner_text())
    # логотипы банков — локальные файлы web/img/banks/ (сборщик скачал), к CDN агрегаторов браузер не ходит
    page.wait_for_function("() => [...document.querySelectorAll('#deposits-root img.dep-logo')]"
                           ".some((i) => i.complete && i.naturalWidth > 0)", timeout=TIMEOUT)
    srcs = page.evaluate("() => [...document.querySelectorAll('#deposits-root img.dep-logo')].map((i) => i.src)")
    assert srcs and all(urlparse(u).path.startswith("/web/img/banks/") for u in srcs), srcs[:5]
    assert logos == [], logos[:5]
    demo.check_clean()


def test_deposits_page_with_given_file(demo):
    _route(demo.page, body=PAYLOAD)
    page = _open(demo)
    rows = page.locator(f"{TABLE} tbody tr")
    assert rows.count() == 2
    text = page.locator(TABLE).inner_text()
    assert "Банк Тест" in text and "Старт" in text
    # эфф. ставка за срок 181 дн. 16 % ежемесячно ≈ 16,54 % (core/analytics/deposits.py)
    assert "16,54" in text, text[:2000]
    # источник Финуслуги не обновился — пометка в плашке
    assert "не обновился" in page.locator("#deposits-root .dep-sources").inner_text()
    assert not BAD_TEXT.search(page.locator("#deposits-root").inner_text())
    demo.check_clean()


def test_deposits_page_demo_without_file(demo):
    _route(demo.page, status=404)
    page = _open(demo)
    assert page.locator(f"{TABLE} tbody tr").count() >= 5
    assert "демонстрационный" in page.locator("#deposits-root .dep-sources").inner_text()
    assert not BAD_TEXT.search(page.locator(f"{TABLE} tbody").inner_text())
    demo.check_clean(allow=(r"Failed to load resource.*404",))
