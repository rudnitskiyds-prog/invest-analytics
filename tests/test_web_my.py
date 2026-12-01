"""Смоук-тесты страниц «Мой портфель» (#/my) и «Ребалансировки» (#/my/rebalance), web/CONTRACT.md, разделы B и «Мой портфель v2».
Живая сессия на поддельном ISS (tests/iss_fake.py), логотипы Т-Банка — заглушка 1x1 (Session). Данные пользователя
хранятся в localStorage страницы (ключ finserv.portfolio.v2; v1 мигрирует при чтении); каждая сессия — чистый профиль."""
from __future__ import annotations

import datetime as dt
import json
import re

import pytest

from tests import iss_fake
from tests.test_web_smoke import IDLE, TIMEOUT, Session, browser, live, server  # noqa: F401  (фикстуры)

KEY = "finserv.portfolio.v2"
LEGACY_KEY = "finserv.portfolio.v1"
TAB_KEYS = ["overview", "assets", "income", "returns", "structure", "ops", "taxes", "manage"]
D_DEPOSIT = (dt.date.today() - dt.timedelta(days=200)).isoformat()
D_BUY = (dt.date.today() - dt.timedelta(days=190)).isoformat()
SBER_QTY, SBER_PRICE, LQDT_QTY, LQDT_PRICE, DEPOSIT = 100, 250.0, 1000, 1.0, 1_000_000.0
CASH = DEPOSIT - SBER_QTY * SBER_PRICE - LQDT_QTY * LQDT_PRICE


def _now_price(secid: str) -> float:
    """Текущая цена в поддельном ISS: LAST = последнее закрытие × 1,004."""
    return round(float(iss_fake.ohlc(secid)["close"].iloc[-1]) * 1.004, 6)


EXPECT_TOTAL = SBER_QTY * _now_price("SBER") + LQDT_QTY * _now_price("LQDT") + CASH


def _rub(text: str) -> float:
    """«1 003 456 ₽» -> 1003456.0"""
    t = re.sub(r"[^\d,.\-−]", "", text).replace("−", "-").replace(",", ".")
    return float(t)


def _open(live, hash_="#/my"):
    live.goto("", hash_)
    return live.page


def _new_portfolio(page, name="Основной"):
    page.fill("#pf-new", name)
    page.click(".pf-create button[type=submit]")
    page.wait_for_selector("#tx-date", state="attached", timeout=TIMEOUT)


def _tab(page, key):
    """Открыть вкладку и дождаться, пока в панели не останется скелетонов загрузки."""
    page.click(f"#my-tab-{key}")
    page.wait_for_selector(f"#my-tab-{key}[aria-selected=true]", timeout=TIMEOUT)
    page.wait_for_function("() => document.querySelector('#my-pane') && !document.querySelector('#my-pane .skeleton')", timeout=TIMEOUT)
    page.wait_for_function(IDLE, timeout=TIMEOUT)


def _on_manage(page):
    assert page.locator("#my-tab-manage[aria-selected=true]").count() == 1, "после операции страница остаётся на «Управлении»"


def _add_tx(page, date, type_, secid="", qty="", price="", amount="", fee=""):
    page.locator(".my-details").first.evaluate("(e) => { e.open = true; }")
    page.fill("#tx-date", date)
    page.select_option("#tx-type", type_)
    for sel, v in (("#tx-secid", secid), ("#tx-qty", qty), ("#tx-price", price), ("#tx-amount", amount), ("#tx-fee", fee)):
        page.fill(sel, v)
    page.click(".tx-form button[type=submit]")
    page.wait_for_selector(".notice-ok", timeout=TIMEOUT)
    _on_manage(page)


def _stored(page, key=KEY):
    raw = page.evaluate(f"() => localStorage.getItem('{key}')")
    return json.loads(raw) if raw else None


def _no_bad_text(page, sel):
    text = page.locator(sel).inner_text()
    bad = re.findall(r"\b(NaN|undefined|null|Infinity)\b", text)
    assert not bad, f"в тексте {sel}: {bad}\n" + "\n".join(line for line in text.splitlines() if re.search(r"NaN|undefined|null|Infinity", line))[:1500]


def _kpis(page):
    page.wait_for_selector(".my-pane .kpis .kpi-value", timeout=TIMEOUT)
    return {k.locator(".kpi-name").evaluate("(e) => e.firstChild.textContent.trim()"): k.locator(".kpi-value").inner_text()
            for k in page.locator(".my-pane .kpis .kpi").all() if k.locator(".kpi-value").count()}


def _fill_portfolio(page):
    _new_portfolio(page)
    _add_tx(page, D_DEPOSIT, "DEPOSIT", amount=str(int(DEPOSIT)))
    _add_tx(page, D_BUY, "BUY", "SBER", str(SBER_QTY), str(SBER_PRICE))
    _add_tx(page, D_BUY, "BUY", "LQDT", str(LQDT_QTY), str(LQDT_PRICE))
    _tab(page, "overview")
    page.wait_for_selector(".my-pane .kpis .kpi-value", timeout=TIMEOUT)


def _asset_rows(page):
    page.wait_for_selector(".my-pane table.my-sort tbody tr", timeout=TIMEOUT)
    return page.evaluate("""() => [...document.querySelectorAll('.my-pane table.my-sort tbody tr')].map((tr) => ({
        text: tr.children[0].textContent, badge: !!tr.querySelector('.asset-badge'),
        cells: [...tr.children].slice(1).map((td) => td.textContent.trim())}))""")


def _hscroll(page) -> int:
    return page.evaluate("() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth")


# ================================================================ #/my
def test_my_starts_empty_and_localstorage_is_clean(live):
    page = _open(live)
    page.wait_for_selector("#my-root .my-empty", timeout=TIMEOUT)
    assert live.visible_panel() == ["panel-my"]
    assert page.locator("a[data-nav=my][aria-current=page]").count() == 1
    assert page.locator("#my-root h2").first.inner_text() == "Мой портфель"
    assert "хранятся только в вашем браузере" in page.locator("#my-root").inner_text()
    assert page.evaluate("() => localStorage.length") == 0, page.evaluate("() => Object.keys(localStorage)")
    assert page.locator("#pf-new").input_value() == "Основной", "для нового пользователя подставлено название"
    assert page.locator("#tx-date").count() == 0, "форма операции появляется после создания портфеля"
    assert page.locator("#my-root a[href*='example=1']").count() >= 1, "кнопка «Посмотреть пример» на пустой странице"
    live.check_clean()


def test_my_full_scenario(live):
    page = _open(live)
    _new_portfolio(page)
    st = _stored(page)
    assert st["version"] == 2 and st["portfolios"][0]["name"] == "Основной"
    assert _stored(page, LEGACY_KEY) is None, "ключ v1 не создаётся"
    _on_manage(page)
    assert "Начните с «Пополнения»" in page.locator("#my-root").inner_text()

    _add_tx(page, D_DEPOSIT, "DEPOSIT", amount=str(int(DEPOSIT)))
    _add_tx(page, D_BUY, "BUY", "sber", str(SBER_QTY), str(SBER_PRICE))        # сумма пустая = количество × цена; тикер приводится к верхнему регистру
    _add_tx(page, D_BUY, "BUY", "LQDT", str(LQDT_QTY), str(LQDT_PRICE), fee="0")
    assert "tab=manage" in live.hash()
    assert [t["secid"] for t in _stored(page)["transactions"]] == [None, "SBER", "LQDT"]

    # обзор: стоимость = бумаги по текущим ценам + свободные деньги, прибыль = стоимость − внесено
    _tab(page, "overview")
    kpis = _kpis(page)
    assert abs(_rub(kpis["Стоимость"]) - EXPECT_TOTAL) <= 1, (kpis, EXPECT_TOTAL)
    assert _rub(kpis["Прибыль"]) == pytest.approx(EXPECT_TOTAL - DEPOSIT, abs=1), kpis
    assert kpis["Доходность XIRR"].strip() not in ("", "—"), "XIRR считается, когда у всех бумаг есть цена"
    assert page.locator(".my-pane canvas").count() >= 1, "графики обзора"
    _no_bad_text(page, "#my-root")

    # активы: позиции с логотипами, строка «Деньги»
    _tab(page, "assets")
    rows = _asset_rows(page)
    sber = next(r for r in rows if "SBER" in r["text"])
    lqdt = next(r for r in rows if "LQDT" in r["text"])
    cash = next(r for r in rows if "Деньги" in r["text"])
    assert sber["badge"] and lqdt["badge"], rows
    assert sber["cells"][0] == str(SBER_QTY) and abs(_rub(sber["cells"][1]) - _now_price("SBER")) < 0.01, sber
    assert abs(_rub(sber["cells"][3]) - SBER_QTY * _now_price("SBER")) <= 1, sber
    assert abs(_rub(cash["cells"][3]) - CASH) <= 1, cash
    _no_bad_text(page, ".my-pane")

    # остальные расчётные вкладки — без ошибок и мусора в тексте
    for key in ("income", "returns", "structure", "taxes"):
        _tab(page, key)
        assert page.locator(".my-pane .notice-error").count() == 0, (key, page.locator(".my-pane").inner_text()[:800])
        _no_bad_text(page, ".my-pane")

    # операции: таблица, удаление (подтверждение), сообщение; остаёмся на «Операциях»
    _tab(page, "ops")
    page.wait_for_selector(".my-pane table tbody tr", timeout=TIMEOUT)
    assert page.locator(".my-pane table.my-table tbody tr").count() == 3
    page.once("dialog", lambda d: d.accept())
    page.locator(".my-pane table.my-table tbody tr").nth(0).get_by_role("button", name=re.compile("Удалить операцию")).click()
    page.wait_for_selector(".notice-ok:has-text('Операция удалена')", timeout=TIMEOUT)
    assert len(_stored(page)["transactions"]) == 2
    assert page.locator("#my-tab-ops[aria-selected=true]").count() == 1

    # экспорт CSV / JSON — скачивание файлов
    _tab(page, "manage")
    page.locator("details", has_text="Импорт и экспорт").evaluate("(e) => { e.open = true; }")
    with page.expect_download() as dl:
        page.get_by_role("button", name="Экспорт CSV").click()
    csv = open(dl.value.path(), "rb").read().decode("utf-8")
    assert dl.value.suggested_filename == "portfolio.csv" and csv.startswith("\ufeffdate,type,secid,qty,price,amount,fee,note\n")
    assert len(csv.strip().splitlines()) == 3                      # заголовок + 2 операции
    with page.expect_download() as dl:
        page.get_by_role("button", name="Экспорт JSON").click()
    exp = json.loads(open(dl.value.path(), encoding="utf-8").read())
    assert exp["version"] == 2 and [p["name"] for p in exp["portfolios"]] == ["Основной"] and len(exp["transactions"]) == 2
    assert exp["assets"] == [] and exp["valuations"] == []

    # импорт CSV с ошибкой: понятное сообщение, ничего не добавлено
    bad = "date,type,secid,qty,price,amount,fee,note\n2025-01-10,DEPOSIT,,,,1000,,\n2025-01-11,XX,SBER,1,1,,,\n"
    page.set_input_files("#csv-file", {"name": "bad.csv", "mimeType": "text/csv", "buffer": bad.encode()})
    page.get_by_role("button", name="Импортировать").click()
    page.wait_for_selector("#my-root .notice-error", timeout=TIMEOUT)
    msg = page.locator("#my-root .notice-error").first.inner_text()
    assert "Строка 3" in msg and "неизвестный тип операции" in msg, msg
    assert len(_stored(page)["transactions"]) == 2
    # импорт без файла
    page.set_input_files("#csv-file", [])
    page.get_by_role("button", name="Импортировать").click()
    page.wait_for_selector("#my-root .notice-error:has-text('Сначала выберите файл')", timeout=TIMEOUT)
    # корректный CSV (;, запятая как десятичный разделитель)
    ok = "date;type;secid;qty;price;amount;fee;note\n2025-01-10;DEPOSIT;;;;5 000,50;;\n"
    page.set_input_files("#csv-file", {"name": "ok.csv", "mimeType": "text/csv", "buffer": ok.encode()})
    page.get_by_role("button", name="Импортировать").click()
    page.wait_for_selector(".notice-ok:has-text('Импортировано 1')", timeout=TIMEOUT)
    txs = _stored(page)["transactions"]
    assert len(txs) == 3 and any(t["amount"] == 5000.5 and t["type"] == "DEPOSIT" for t in txs)
    _on_manage(page)
    live.check_clean()


def test_my_non_market_asset_flow(live):
    """Нерыночный актив: создание, вложение с парным пополнением, оценка; стоимость на «Обзоре» — по оценке."""
    page = _open(live)
    _new_portfolio(page, "Подушка")
    page.fill("#as-name", "Вклад в банке")
    page.select_option("#as-class", "deposit")
    page.get_by_role("button", name="Добавить актив").click()
    page.wait_for_selector(".notice-ok:has-text('Вклад в банке')", timeout=TIMEOUT)
    _on_manage(page)
    st = _stored(page)
    assert [(a["name"], a["class"]) for a in st["assets"]] == [("Вклад в банке", "deposit")]
    # форма переключилась на нерыночный актив
    page.locator(".my-details").first.evaluate("(e) => { e.open = true; }")
    page.wait_for_selector("#atx-amount", timeout=TIMEOUT)
    page.fill("#atx-date", D_DEPOSIT)
    page.select_option("#atx-type", "BUY")
    page.fill("#atx-amount", "100 000")
    assert page.locator("#atx-ext").is_checked(), "по умолчанию — из внешних средств"
    page.locator(".tx-form button[type=submit]").click()
    page.wait_for_selector(".notice-ok:has-text('Пополнение')", timeout=TIMEOUT)
    _on_manage(page)
    txs = _stored(page)["transactions"]
    aid = st["assets"][0]["id"]
    assert sorted((t["type"], t["asset_id"], t["amount"]) for t in txs) == [("BUY", aid, 100000), ("DEPOSIT", None, 100000)]
    # оценка стоимости
    page.locator("details.my-asset").first.evaluate("(e) => { e.open = true; }")
    page.fill("details.my-asset .my-val-add input[type=date]", D_BUY)
    page.fill("details.my-asset .my-val-add input[inputmode=decimal]", "103000")
    page.locator("details.my-asset .my-val-add button[type=submit]").click()
    page.wait_for_selector(".notice-ok:has-text('Оценка')", timeout=TIMEOUT)
    vals = _stored(page)["valuations"]
    assert [(v["asset_id"], v["date"], v["value"]) for v in vals] == [(aid, D_BUY, 103000)]
    _tab(page, "overview")
    kpis = _kpis(page)
    assert _rub(kpis["Стоимость"]) == pytest.approx(103000, abs=1), kpis
    assert _rub(kpis["Прибыль"]) == pytest.approx(3000, abs=1), kpis
    _no_bad_text(page, "#my-root")
    _tab(page, "structure")
    assert "Вклады" in page.locator(".my-pane").inner_text()
    live.check_clean()


def test_my_legacy_v1_is_migrated(browser, server):
    """Данные v1 из прошлой версии читаются; первая запись идёт в v2, ключ v1 не меняется."""
    s = Session(browser, server, live=True)
    src = json.dumps(SEED)
    s.page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('{LEGACY_KEY}', {json.dumps(src)}); sessionStorage.setItem('seeded', '1'); }}")
    try:
        s.goto("", "#/my")
        page = s.page
        page.wait_for_selector(".my-pane .kpis .kpi-value", timeout=TIMEOUT)
        assert SEED["portfolios"][0]["name"] in page.locator("#my-root").inner_text()
        assert _stored(page) is None, "чтение ничего не пишет"
        _tab(page, "manage")
        _add_tx(page, D_BUY, "DEPOSIT", amount="1000")
        v2 = _stored(page)
        assert v2["version"] == 2 and len(v2["transactions"]) == len(SEED["transactions"]) + 1
        assert v2["portfolios"][0]["kind"] == "broker"
        assert page.evaluate(f"() => localStorage.getItem('{LEGACY_KEY}')") == src
        s.check_clean()
    finally:
        s.close()


def test_my_form_validation_messages(live):
    page = _open(live)
    _new_portfolio(page)
    page.locator(".my-details").first.evaluate("(e) => { e.open = true; }")
    page.select_option("#tx-type", "BUY")
    page.fill("#tx-secid", "")
    page.fill("#tx-qty", "5")
    page.fill("#tx-price", "10")
    page.click(".tx-form button[type=submit]")
    page.wait_for_selector(".tx-form .notice-error", timeout=TIMEOUT)
    assert "нужен тикер" in page.locator(".tx-form .notice-error").inner_text()
    page.fill("#tx-secid", "SBER")
    page.fill("#tx-qty", "abc")
    page.click(".tx-form button[type=submit]")
    assert "неотрицательные числа" in page.locator(".tx-form .notice-error").inner_text()
    assert _stored(page)["transactions"] == []
    # повтор названия портфеля — понятная ошибка, без учёта регистра
    page.fill("#pf-new", "основной")
    page.click(".pf-create button[type=submit]")
    page.wait_for_selector("#pf-err .notice-error", timeout=TIMEOUT)
    assert "уже есть" in page.locator("#pf-err").inner_text()
    assert len(_stored(page)["portfolios"]) == 1
    live.check_clean()


def test_my_delete_portfolio_and_json_import(live):
    page = _open(live)
    _new_portfolio(page)
    _add_tx(page, D_DEPOSIT, "DEPOSIT", amount="1000")
    # JSON из другого браузера (v1): замена данных (подтверждение), затем удаление портфеля
    doc = {"version": 1, "nextId": 5, "portfolios": [{"id": 1, "name": "Из файла", "created": "2025-01-01", "benchmark": "MCFTR", "target": {}, "rebalance": "A", "band": 0.05, "last_rebalance": None}],
           "transactions": [{"id": 2, "portfolio_id": 1, "date": "2025-01-02", "type": "DEPOSIT", "secid": None, "qty": 0, "price": 0, "amount": 777, "fee": 0, "note": ""}]}
    page.locator("details", has_text="Импорт и экспорт").evaluate("(e) => { e.open = true; }")
    page.on("dialog", lambda d: d.accept())
    page.set_input_files("#json-file", {"name": "p.json", "mimeType": "application/json", "buffer": json.dumps(doc).encode()})
    page.get_by_role("button", name="Загрузить из JSON").click()
    page.wait_for_selector(".notice-ok:has-text('Данные загружены')", timeout=TIMEOUT)
    st = _stored(page)
    assert [p["name"] for p in st["portfolios"]] == ["Из файла"] and st["version"] == 2
    _on_manage(page)
    # не JSON — понятное сообщение
    page.locator("details", has_text="Импорт и экспорт").evaluate("(e) => { e.open = true; }")
    page.set_input_files("#json-file", {"name": "x.json", "mimeType": "application/json", "buffer": b"not json"})
    page.get_by_role("button", name="Загрузить из JSON").click()
    page.wait_for_selector("#my-root .notice-error:has-text('не JSON')", timeout=TIMEOUT)
    page.get_by_role("button", name="Удалить портфель").click()
    page.wait_for_selector("#my-root .my-empty #pf-new", timeout=TIMEOUT)
    assert _stored(page)["portfolios"] == [] and _stored(page)["transactions"] == []
    live.check_clean()


def test_my_works_when_localstorage_is_blocked(browser, server):
    s = Session(browser, server, live=True)
    s.page.add_init_script("Storage.prototype.setItem = function () { throw new Error('QuotaExceededError'); };")
    try:
        s.goto("", "#/my")
        page = s.page
        _new_portfolio(page)
        assert "пропадёт при её закрытии" in page.locator("#my-root").inner_text()
        _add_tx(page, D_DEPOSIT, "DEPOSIT", amount="1000")
        _tab(page, "overview")
        assert _rub(_kpis(page)["Стоимость"]) == pytest.approx(1000, abs=0.5)
        assert page.evaluate("() => localStorage.length") == 0
        s.check_clean()
    finally:
        s.close()


# ================================================================ #/my/rebalance
def test_rebalance_without_portfolio(live):
    page = _open(live, "#/my/rebalance")
    page.wait_for_selector("#rebalance-root h2", timeout=TIMEOUT)
    assert live.visible_panel() == ["panel-rebalance"]
    assert page.locator("a[data-nav=my][aria-current=page]").count() == 1
    assert "Сначала создайте портфель" in page.locator("#rebalance-root").inner_text()
    assert page.locator("#rebalance-root a[href='#/my']").count() == 1
    live.check_clean()


def test_rebalance_full_scenario(live):
    page = _open(live)
    _fill_portfolio(page)
    page.click("a[href='#/my/rebalance']") if page.locator("a[href='#/my/rebalance']").count() else page.evaluate("() => { location.hash = '#/my/rebalance'; }")
    page.wait_for_selector("#rb-rule", timeout=TIMEOUT)
    assert live.visible_panel() == ["panel-rebalance"]
    # редактор целей заполнен бумагами портфеля поровну; без целей — подсказка
    assert page.locator("input.rb-tk").count() == 2
    assert [page.locator("input.rb-tk").nth(i).input_value() for i in range(2)] == ["LQDT", "SBER"]
    assert "100" in page.locator("#rb-sum").inner_text()
    # цели 60/40, ежеквартально, коридор 5 п.п.
    for i, (tk, pc) in enumerate((("SBER", "60"), ("LQDT", "40"))):
        page.locator("input.rb-tk").nth(i).fill(tk)
        page.locator("input.rb-pct").nth(i).fill(pc)
    page.select_option("#rb-rule", "Q")
    page.fill("#rb-band", "5")
    page.get_by_role("button", name="Сохранить правило").click()
    page.wait_for_selector(".notice-ok:has-text('Правило сохранено')", timeout=TIMEOUT)
    pf = _stored(page)["portfolios"][0]
    assert pf["target"] == pytest.approx({"SBER": 0.6, "LQDT": 0.4}) and pf["rebalance"] == "Q" and pf["band"] == pytest.approx(0.05)

    # ближайшие даты: 8 строк по кварталам, кнопка .ics
    page.wait_for_selector("h3:has-text('Ближайшие даты')", timeout=TIMEOUT)
    dates = page.locator("section.card:has(h3:has-text('Ближайшие даты')) tbody tr")
    assert dates.count() == 8
    with page.expect_download() as dl:
        page.get_by_role("button", name="Добавить в календарь (.ics)").click()
    ics = open(dl.value.path(), "rb").read().decode("utf-8")   # байты: CRLF не должен превратиться в LF
    assert dl.value.suggested_filename == "rebalance_Основной.ics"
    assert ics.startswith("BEGIN:VCALENDAR\r\n") and ics.endswith("END:VCALENDAR") and ics.count("BEGIN:VEVENT") == 8
    assert not re.search(r"(?<!\r)\n", ics) and "SUMMARY:Ребалансировка — Основной" in ics
    months = re.findall(r"DTSTART;VALUE=DATE:\d{4}(\d{2})\d{2}", ics)
    assert set(months) <= {"03", "06", "09", "12"}, months

    # отклонения и заявки
    page.wait_for_selector("section.card:has(h3:has-text('Отклонение')) table tbody tr", timeout=TIMEOUT)
    assert page.locator("section.card:has(h3:has-text('Отклонение')) tbody tr").count() == 2
    assert page.locator("section.card:has(h3:has-text('Отклонение')) canvas").count() == 1
    assert page.locator("section.card:has(h3:has-text('Отклонение')) .notice").count() == 1
    page.wait_for_selector("section.card:has(h3:has-text('Заявки')) table tbody tr", timeout=TIMEOUT)
    orders = page.locator("section.card:has(h3:has-text('Заявки')) tbody tr")
    actions = [orders.nth(i).locator("td").first.inner_text() for i in range(orders.count())]
    assert orders.count() == 2 and set(actions) <= {"Купить", "Продать", "—"}, actions
    assert actions == sorted(actions, key=["Продать", "Купить", "—"].index), "порядок: продать → купить → —"
    hint_with = page.locator("section.card:has(h3:has-text('Заявки')) .hint").last.inner_text()
    assert "Покупки" in hint_with and "округлено вниз до целых лотов" in hint_with
    # свободные деньги (974 тыс. ₽) учитываются только при включённом переключателе
    page.uncheck("#rb-cash")
    page.wait_for_function("(old) => document.querySelector(\"section.card:has(h3) .hint:last-child\") !== null && "
                           "[...document.querySelectorAll('.card .hint')].some((h) => h.textContent.includes('Покупки') && h.textContent !== old)",
                           arg=hint_with, timeout=TIMEOUT)
    # комиссия: нечисло — понятная ошибка; число — пересчёт
    page.fill("#rb-comm", "abc")
    page.locator("#rb-comm").dispatch_event("change")
    page.wait_for_selector("section.card:has(h3:has-text('Заявки')) .notice-error", timeout=TIMEOUT)
    assert "от 0 до 1 процента" in page.locator("section.card:has(h3:has-text('Заявки')) .notice-error").inner_text()
    page.fill("#rb-comm", "0,1")
    page.locator("#rb-comm").dispatch_event("change")
    page.wait_for_selector("section.card:has(h3:has-text('Заявки')) tbody tr", timeout=TIMEOUT)
    # «выполнено»
    page.get_by_role("button", name="Отметить ребалансировку выполненной").click()
    page.wait_for_selector(".notice-ok:has-text('Дата сохранена')", timeout=TIMEOUT)
    assert _stored(page)["portfolios"][0]["last_rebalance"] == dt.date.today().isoformat()
    assert "Последняя ребалансировка" in page.locator("#rebalance-root").inner_text()
    _no_bad_text(page, "#rebalance-root")
    live.check_clean()


def test_rebalance_validation_and_no_rule(live):
    page = _open(live)
    _fill_portfolio(page)
    page.evaluate("() => { location.hash = '#/my/rebalance'; }")
    page.wait_for_selector("#rb-rule", timeout=TIMEOUT)
    assert "Задайте целевые доли" in page.locator(".rb-rest").inner_text()
    page.locator("input.rb-pct").first.fill("-5")
    page.get_by_role("button", name="Сохранить правило").click()
    page.wait_for_selector("section.card .notice-error", timeout=TIMEOUT)
    assert "неотрицательное число" in page.locator("section.card .notice-error").first.inner_text()
    page.locator("input.rb-pct").first.fill("50")
    page.fill("#rb-band", "99")
    page.get_by_role("button", name="Сохранить правило").click()
    assert "от 0 до 50" in page.locator("section.card .notice-error").first.inner_text()
    page.fill("#rb-band", "5")
    page.select_option("#rb-rule", "none")
    page.get_by_role("button", name="Сохранить правило").click()
    page.wait_for_selector(".notice-ok:has-text('Правило сохранено')", timeout=TIMEOUT)
    page.wait_for_selector("h3:has-text('Ближайшие даты')", timeout=TIMEOUT)
    assert "плановых дат нет" in page.locator("#rebalance-root").inner_text()
    assert page.get_by_role("button", name="Добавить в календарь (.ics)").count() == 0
    live.check_clean()


# ================================================================ мобильная вёрстка
SEED = {"version": 1, "nextId": 20, "portfolios": [
    {"id": 1, "name": "Основной портфель с довольно длинным названием", "created": D_DEPOSIT, "benchmark": "MCFTR",
     "target": {"SBER": 0.6, "LQDT": 0.4}, "rebalance": "Q", "band": 0.05, "last_rebalance": None}],
    "transactions": [
        {"id": 2, "portfolio_id": 1, "date": D_DEPOSIT, "type": "DEPOSIT", "secid": None, "qty": 0, "price": 0, "amount": DEPOSIT, "fee": 0, "note": ""},
        {"id": 3, "portfolio_id": 1, "date": D_BUY, "type": "BUY", "secid": "SBER", "qty": SBER_QTY, "price": SBER_PRICE, "amount": SBER_QTY * SBER_PRICE, "fee": 12.5, "note": ""},
        {"id": 4, "portfolio_id": 1, "date": D_BUY, "type": "BUY", "secid": "LQDT", "qty": LQDT_QTY, "price": LQDT_PRICE, "amount": LQDT_QTY * LQDT_PRICE, "fee": 0, "note": ""}]}


@pytest.mark.parametrize("hash_, ready", [("#/my", "#my-root .kpis .kpi-value"), ("#/my/rebalance", "#rebalance-root section.card:has(h3:has-text('Заявки')) tbody tr")])
def test_mobile_375_no_horizontal_scroll(browser, server, hash_, ready):
    s = Session(browser, server, live=True, width=375)
    s.page.add_init_script(f"if (!localStorage.getItem('{KEY}') && !localStorage.getItem('{LEGACY_KEY}')) "
                           f"localStorage.setItem('{LEGACY_KEY}', {json.dumps(json.dumps(SEED))});")
    try:
        s.goto("", hash_)
        page = s.page
        page.wait_for_selector(ready, timeout=TIMEOUT)
        page.wait_for_function(IDLE, timeout=TIMEOUT)
        page.wait_for_timeout(500)
        assert _hscroll(page) <= 0, f"горизонтальная прокрутка {hash_}: +{_hscroll(page)} px"
        if hash_ == "#/my":
            for tab in TAB_KEYS[1:]:                                # остальные вкладки на узком экране
                _tab(page, tab)
                page.wait_for_timeout(300)
                assert _hscroll(page) <= 0, f"вкладка {tab}: +{_hscroll(page)} px"
            page.locator("details", has_text="Импорт и экспорт").evaluate("(e) => { e.open = true; }")
            page.locator(".my-details").first.evaluate("(e) => { e.open = true; }")
            assert _hscroll(page) <= 0, "раскрытые формы"
        s.check_clean()
    finally:
        s.close()


# ================================================================ круг 2: долг пополнений (info), периоды, нерыночный актив в ребалансировке
D_LATE = (dt.date.today() - dt.timedelta(days=185)).isoformat()
SEED_V2 = {"version": 2, "nextId": 50, "portfolios": [
    {"id": 1, "name": "Покупки раньше пополнений", "kind": "broker", "created": D_BUY, "benchmark": "MCFTR", "target": {"SBER": 1.0},
     "rebalance": "Q", "band": 0.05, "last_rebalance": None, "goals": {"income_month": None, "return_year": None}}],
    "assets": [{"id": 2, "portfolio_id": 1, "name": "Вклад «Тестовый»", "class": "deposit", "note": ""}],
    "valuations": [{"id": 3, "asset_id": 2, "date": D_LATE, "value": 51000}],
    "transactions": [
        {"id": 10, "portfolio_id": 1, "date": D_BUY, "type": "BUY", "secid": "SBER", "asset_id": None, "qty": SBER_QTY, "price": SBER_PRICE,
         "amount": SBER_QTY * SBER_PRICE, "fee": 0, "note": ""},
        {"id": 11, "portfolio_id": 1, "date": D_BUY, "type": "BUY", "secid": None, "asset_id": 2, "qty": 0, "price": 0, "amount": 50000, "fee": 0, "note": ""},
        {"id": 12, "portfolio_id": 1, "date": D_LATE, "type": "DEPOSIT", "secid": None, "asset_id": None, "qty": 0, "price": 0,
         "amount": SBER_QTY * SBER_PRICE + 50000, "fee": 0, "note": "внёс позже"}]}


def _seeded(browser, server, **kw):
    s = Session(browser, server, live=True, **kw)
    s.page.add_init_script(f"if (!localStorage.getItem('{KEY}')) localStorage.setItem('{KEY}', {json.dumps(json.dumps(SEED_V2))});")
    return s


def test_my_late_deposit_info_and_short_periods(browser, server):
    s = _seeded(browser, server)
    try:
        s.goto("", "#/my")
        page = s.page
        kp = _kpis(page)
        page.wait_for_selector("#my-root .my-warn .notice", timeout=TIMEOUT)
        infos = page.locator("#my-root .my-warn .notice-info").all_inner_texts()
        warns = page.locator("#my-root .my-warn .notice-warn").all_inner_texts()
        assert any("позже покупок" in t for t in infos), (infos, warns)
        assert not any("не хватало денег" in t or "позже покупок" in t for t in warns), warns
        # долг погашен: деньги 0, внесено = сумма пополнения, стоимость = SBER по текущей цене + оценка вклада
        assert abs(_rub(kp["Стоимость"]) - (SBER_QTY * _now_price("SBER") + 51000)) <= 1, kp
        assert _rub(kp["Прибыль"]) == pytest.approx(SBER_QTY * _now_price("SBER") + 51000 - (SBER_QTY * SBER_PRICE + 50000), abs=1), kp
        # история ~190 дней: 1Y и 3Y — неактивные кнопки, 1M и ALL — активные
        page.wait_for_selector(".my-seg-periods .seg-btn[data-k='3Y']", timeout=TIMEOUT)
        dis = {k: page.locator(f".my-seg-periods .seg-btn[data-k='{k}']").is_disabled() for k in ("1M", "3M", "1Y", "3Y", "ALL")}
        assert dis == {"1M": False, "3M": False, "1Y": True, "3Y": True, "ALL": False}, dis
        _no_bad_text(page, "#my-root")
        s.check_clean()
    finally:
        s.close()


def test_rebalance_with_non_market_asset(browser, server):
    s = _seeded(browser, server)
    try:
        s.goto("", "#/my/rebalance")
        page = s.page
        page.wait_for_selector("#rebalance-root section.card:has(h3:has-text('Отклонение'))", timeout=TIMEOUT)
        page.wait_for_function(IDLE, timeout=TIMEOUT)
        text = page.locator("#rebalance-root").inner_text()
        assert "вне целевой структуры" in text and "Вклад «Тестовый»" in text, text[:1500]
        _no_bad_text(page, "#rebalance-root")
        rows = page.locator("section.card:has(h3:has-text('Отклонение')) tbody tr th").all_inner_texts()
        assert rows == ["SBER"], rows
        s.check_clean()
    finally:
        s.close()
