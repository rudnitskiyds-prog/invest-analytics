"""Браузерные тесты симулятора трейдинга #/simulator: свечи поддельного ISS (синтетика), сети нет."""
import json

from tests import iss_fake
from tests.test_web_smoke import BAD_TEXT, TIMEOUT, Session, browser, demo, live, server, sync_api  # noqa: F401

CHART = ".tm-chart"
READY = "() => !document.body.classList.contains('is-busy') && document.querySelector('.tm-chart')?.dataset.last && !document.querySelector('#tm-game').hidden"


def _open(s, hash_="#/simulator?s=SBER&tf=D&sc=covid"):
    s.goto("", hash_)
    s.page.wait_for_function(READY, timeout=TIMEOUT)
    return s.page


def _data(page, key):
    return page.get_attribute(CHART, f"data-{key}")


def _num(page, sel) -> float:
    return float(page.inner_text(sel).replace("\xa0", "").replace("\u202f", "").replace(" ", "").replace("−", "-").replace(",", ".").rstrip("₽"))


def _pick(page, key, value):
    page.click(f"#tm-menu [data-k='{key}']")
    page.click(value)


def test_terminal_future_hidden_and_player(live):  # noqa: F811
    page = _open(live)
    assert live.visible_panel() == ["panel-terminal"] and page.is_disabled("#tm-back")
    first = _data(page, "last")
    assert "2020-01-28" < first < "2020-02-03"
    page.click("#tm-next")
    assert _data(page, "last") >= "2020-02-03" and page.is_enabled("#tm-back")
    page.click("#tm-back")
    assert _data(page, "last") == first
    page.focus("#tm-name")
    page.keyboard.press("ArrowRight")
    page.evaluate("() => { const e = document.querySelector('#tm-speed'); e.value = '10'; e.dispatchEvent(new Event('input')); }")
    page.focus("#tm-name")
    page.keyboard.press("Space")
    page.wait_for_function("() => document.querySelector('#tm-progress').value > 4", timeout=TIMEOUT)
    page.keyboard.press("Space")
    stopped = _data(page, "last")
    page.wait_for_timeout(350)
    assert _data(page, "last") == stopped and page.inner_text("#tm-play") == "Пуск"
    live.check_clean()


def test_terminal_trade_risk_lists_and_stats(live):  # noqa: F811
    page = _open(live)
    price = _num(page, "#tm-close")
    page.click("[data-risk='1']")
    assert "Сначала укажите стоп-лосс" in page.inner_text("#tm-error")
    page.fill("#tm-stop", str(price * 1.2))
    page.click("#tm-buy")
    assert "Стоп-лосс для покупки ставят ниже" in page.inner_text("#tm-error")
    page.fill("#tm-stop", f"{price * 0.8:.2f}".replace(".", ","))
    page.click("[data-risk='1']")
    assert "это 1,0" in page.inner_text("#tm-est").replace("\xa0", " ")
    page.click("#tm-buy")
    assert page.locator("#tm-table tbody tr").count() == 1 and page.input_value("#tm-stop") == "" and page.is_disabled("#tm-back")
    assert int(_data(page, "levels")) == 2 and int(_data(page, "markers")) == 1
    page.fill("#tm-table [data-exit='take']", str(price * 0.5))
    page.keyboard.press("Tab")
    assert "Тейк-профит для покупки ставят выше" in page.inner_text("#tm-error") and page.input_value("#tm-table [data-exit='take']") == ""
    page.click("#tm-half")
    page.click("#tm-next")
    page.click("#tm-reverse")
    assert "Продажа" in page.inner_text("#tm-table")
    page.click("#tm-closeall")
    page.click("#tm-lists [data-k='history']")
    assert page.locator("#tm-table tbody tr").count() == 3 and "вручную" in page.inner_text("#tm-table")
    assert _num(page, "#tm-balance") == _num(page, "#tm-equity")
    page.select_option("#tm-leverage", "5")
    page.click("[data-share='100']")
    page.click("#tm-sell")
    assert "залог" in page.inner_text("#tm-est") and page.inner_text("#tm-margin") != "0 ₽"
    page.click("#tm-tabs [data-k='stats']")
    page.wait_for_function("() => window.Chart.getChart('tm-equity-chart')", timeout=TIMEOUT)
    text = page.inner_text("#panel-terminal")
    assert "Фактор прибыли" in text and not BAD_TEXT.search(text), text
    live.check_clean()


def test_terminal_pending_orders_and_saved_account(live):  # noqa: F811
    page = _open(live)
    price = _num(page, "#tm-close")
    page.click("#tm-type [data-k='limit']")
    page.fill("#tm-price", str(price * 1.5))
    page.click("#tm-buy")
    assert "Лимитная заявка ждёт цену лучше" in page.inner_text("#tm-error")
    page.click("#tm-sell")
    assert "Продать" not in page.inner_text("#tm-table") and page.locator("#tm-table tbody tr").count() == 1
    page.click("#tm-menu [data-k='draw']")
    page.fill("#tm-level", str(price))
    page.click("#tm-drawer form button")
    assert _data(page, "drawings") == "1"
    last = _data(page, "last")
    live.goto("", "#/")
    page = _open(live, "#/simulator")          # без параметров — последний счёт
    assert _data(page, "last") == last and _data(page, "drawings") == "1" and "Заявки 1" in page.inner_text("#tm-lists")
    # новая игра поверх сделок — только после подтверждения
    page.click("#tm-tf [data-k='W']")
    assert page.locator("#tm-no").count() == 1
    page.click("#tm-no")
    assert page.get_attribute("#tm-tf [data-k='D']", "aria-pressed") == "true" and _data(page, "tf") == "D"
    page.click("#tm-tf [data-k='W']")
    page.click("#tm-yes")
    page.wait_for_function("() => document.querySelector('.tm-chart')?.dataset.tf === 'W'", timeout=TIMEOUT)
    assert "Заявки 0" in page.inner_text("#tm-lists")
    live.check_clean()


def test_terminal_draw_by_mouse_and_indicators(live):  # noqa: F811
    page = _open(live)
    _pick(page, "draw", "#tm-tools [data-k='fib']")
    page.click(CHART, position={"x": 200, "y": 100})
    assert "вторая точка" in page.inner_text("#tm-tool-note")
    page.wait_for_timeout(600)   # иначе библиотека примет второе нажатие за двойное
    page.click(CHART, position={"x": 400, "y": 200})
    assert _data(page, "drawings") == "1" and page.get_attribute("#tm-tools [data-k='fib']", "aria-pressed") == "false"
    page.click("#tm-clear")
    assert _data(page, "drawings") == "0"
    live.check_clean()


def test_terminal_indicators_like_tradingview(live):  # noqa: F811
    page = _open(live)
    assert _data(page, "items") == "volume sma sma" and _data(page, "panes") == "0"
    page.click("#tm-menu [data-k='indicators']")
    page.fill("#tm-ind-search", "боллин")
    assert page.locator("#tm-dialog [data-add]").count() == 1
    page.click("[data-add='bands']")
    page.fill("#tm-ind-search", "")
    for key in ("donchian", "rsi", "rsi", "macd", "stoch", "atr"):
        page.click(f"[data-add='{key}']")
    assert _data(page, "panes") == "5" and page.locator(".tm-pane").count() == 6
    page.click("[data-add='rsi']")
    assert "Больше не поместится" in page.inner_text("#tm-ind-note") and _data(page, "panes") == "5"
    page.keyboard.press("Escape")
    # у каждого осциллятора своё окно и подпись в нём, значения — числа
    assert page.locator(".tm-pane .tm-legend [data-type='rsi']").count() == 2
    text = page.inner_text(CHART)
    assert "Боллинджер 20 2" in text and "MACD 12 26 9" in text and not BAD_TEXT.search(text), text
    # настройки: неверный период не принимается, верный меняет подпись
    rsi = page.locator("[data-type='rsi']").first
    rsi.hover()
    rsi.locator("[data-act='set']").click()
    page.fill("#tm-set-0", "0")
    page.click("#tm-dialog [type='submit']")
    assert "от 1 до 500" in page.inner_text("#tm-dialog")
    page.fill("#tm-set-0", "7")
    page.click("#tm-dialog [type='submit']")
    assert "RSI 7" in rsi.inner_text()
    macd = page.locator("[data-type='macd']")
    macd.hover()
    macd.locator("[data-act='hide']").click()
    assert "is-off" in macd.get_attribute("class")
    for key in ("stoch", "atr"):
        row = page.locator(f"[data-type='{key}']")
        row.hover()
        row.locator("[data-act='drop']").click()
    assert _data(page, "panes") == "3" and page.locator(".tm-pane").count() == 4
    # значения следуют за курсором в любом окне
    last = rsi.inner_text()
    page.locator(".tm-pane").nth(1).hover(position={"x": 300, "y": 90})
    page.wait_for_function("(t) => document.querySelector(\"[data-type='rsi']\").innerText !== t", arg=last, timeout=TIMEOUT)
    items = _data(page, "items")
    page.click("#tm-next")
    live.goto("", "#/")
    page = _open(live, "#/simulator")
    assert _data(page, "items") == items and "RSI 7" in page.inner_text(CHART)
    live.check_clean()

def test_terminal_challenge_hides_and_reveals(live):  # noqa: F811
    page = _open(live)
    page.evaluate("() => { Math.random = () => 0; }")      # первая бумага списка, SBER
    _pick(page, "challenge", "#tm-blind")
    page.wait_for_function("() => document.querySelector('#tm-name')?.textContent.startsWith('Челлендж')", timeout=TIMEOUT)
    shown = page.inner_text("#tm-sim")
    assert "SBER" not in shown and "Сбер" not in shown and "2014" not in shown and page.input_value("#tm-ticker") == ""
    assert abs(_num(page, "#tm-close") - 100) < 0.01
    page.click("#tm-buy")
    page.evaluate("() => { for (let i = 0; i < 60; i++) document.querySelector('#tm-next').click(); }")
    note = page.inner_text("#tm-note")
    assert "SBER" in note and "2014" in note and page.is_disabled("#tm-buy")
    assert "blind" not in page.evaluate("() => localStorage.getItem('finserv.terminal.v1')")
    live.check_clean()


def test_terminal_first_lesson(live):  # noqa: F811
    page = _open(live)
    _pick(page, "lessons", "[data-lesson='0']")
    page.wait_for_selector("#tm-lesson ol", timeout=TIMEOUT)
    page.click("#tm-buy")
    assert page.locator("#tm-lesson .is-done").count() == 1
    assert page.input_value("#tm-table [data-exit='stop']") and page.input_value("#tm-table [data-exit='take']")
    page.evaluate("() => { for (let i = 0; i < 140 && !document.querySelector('#tm-lesson p'); i++) document.querySelector('#tm-next').click(); }")
    assert "Урок пройден" in page.inner_text("#tm-lesson")
    live.check_clean()


def test_terminal_backtest(live):  # noqa: F811
    page = _open(live)
    page.click("#tm-tabs [data-k='backtest']")
    assert page.locator("#tm-ticker").is_hidden()
    page.fill("#tm-p-fast", "60")
    page.click("#tm-bt-run")
    page.wait_for_selector("#tm-bt-out .notice-error", timeout=TIMEOUT)
    assert "короче медленной" in page.inner_text("#tm-bt-out")
    for sid in ("ma", "rsi", "donchian", "macd", "bands", "stoch"):
        page.select_option("#tm-bt-id", sid)
        page.select_option("#tm-bt-short", "1")
        page.click("#tm-bt-run")
        page.wait_for_function("() => !document.body.classList.contains('is-busy') && document.querySelector('#tm-bt-t')", timeout=TIMEOUT)
        text = page.inner_text("#tm-bt-out")
        assert "Купил и держал" in text and not BAD_TEXT.search(text), text
    live.check_clean()


def test_terminal_week_plays_without_false_stops(live):  # noqa: F811
    page = _open(live, "#/simulator?s=SBER&tf=W&sc=covid")
    page.focus("#tm-name")
    page.keyboard.press("Space")
    page.wait_for_function("() => document.querySelector('#tm-progress').value > 2", timeout=TIMEOUT)
    assert page.inner_text("#tm-play") == "Пауза" and page.inner_text("#tm-note") == ""
    live.check_clean()


def test_terminal_no_trading_after_peek(live):  # noqa: F811
    page = _open(live)
    page.click("#tm-next")
    page.click("#tm-back")
    page.click("#tm-buy")
    assert "Вы уже видели" in page.inner_text("#tm-error") and "Позиции 0" in page.inner_text("#tm-lists")
    page.click("#tm-next")
    page.click("#tm-buy")
    assert "Позиции 1" in page.inner_text("#tm-lists")
    live.check_clean()


def test_terminal_review_after_game(live):  # noqa: F811
    page = _open(live)
    page.click("#tm-tabs [data-k='stats']")
    assert "Закройте хотя бы одну сделку" in page.inner_text("#tm-review")
    page.click("#tm-tabs [data-k='sim']")
    page.click("#tm-buy")
    page.click("#tm-next")
    page.click("#tm-closeall")
    page.evaluate("() => { for (let i = 0; i < 200 && !document.querySelector('#tm-to-stats'); i++) document.querySelector('#tm-next').click(); }")
    page.click("#tm-to-stats")
    text = page.inner_text("#tm-review").replace("\xa0", " ")
    assert "Без стоп-лосса при открытии: 1 из 1" in text and "Закрытых сделок: 1," in text and "а не советы" in text and not BAD_TEXT.search(text), text
    live.check_clean()


def test_terminal_history_lesson(live):  # noqa: F811
    """Урок по истории: своя последняя свеча и набор индикаторов, разбор только в конце, набор человека не тронут."""
    page = live.page
    page.add_init_script("(() => { const f = window.fetch; window.fetch = (u, ...a) => f(typeof u === 'string' ? u.replace('/securities/MOEX', '/securities/SBER') : u, ...a); })()")
    _open(live)
    own = _data(page, "items")
    _pick(page, "lessons", "[data-lesson='7']")
    page.wait_for_function("() => document.querySelector('.tm-chart')?.dataset.items === 'ad cho'", timeout=TIMEOUT)
    assert "2026-07-1" in _data(page, "last") and page.locator("#tm-lesson-after").count() == 0
    page.evaluate("() => { for (let i = 0; i < 40 && !document.querySelector('#tm-lesson-after'); i++) document.querySelector('#tm-next').click(); }")
    assert "22 июля" in page.inner_text("#tm-lesson-after") and "Урок пройден" in page.inner_text("#tm-lesson")
    assert "разбор открыт над графиком" in page.inner_text("#tm-note")
    page.reload()
    page.wait_for_function(READY, timeout=TIMEOUT)
    assert "Урок пройден" in page.inner_text("#tm-lesson") and _data(page, "items") == "ad cho"
    page.locator("[data-type='cho']").hover()
    page.click("[data-type='cho'] [data-act='set']")
    assert "ложных сигналов" in page.inner_text("#tm-ind-tip")
    page.keyboard.press("Escape")
    _pick(page, "scenarios", "[data-sc='covid']")
    page.wait_for_function("(v) => document.querySelector('.tm-chart')?.dataset.items === v", arg=own, timeout=TIMEOUT)
    live.check_clean()


def test_terminal_every_indicator_draws(live):  # noqa: F811
    page = _open(live)
    page.evaluate("() => localStorage.setItem('finserv.terminal.indicators', '[]')")
    live.goto("?x=1", "#/simulator?s=SBER&tf=D&sc=covid")
    page.wait_for_function(READY, timeout=TIMEOUT)
    assert _data(page, "items") == ""
    page.click("#tm-menu [data-k='indicators']")
    kinds = page.eval_on_selector_all("#tm-dialog [data-add]", "(x) => x.map((e) => e.dataset.add)")
    assert len(kinds) == 26
    page.keyboard.press("Escape")
    for kind in kinds:
        page.click("#tm-menu [data-k='indicators']")
        page.click(f"[data-add='{kind}']")
        page.keyboard.press("Escape")
        row = page.locator(f"[data-type='{kind}']")
        text = row.inner_text()
        assert any(ch.isdigit() for ch in text) and not BAD_TEXT.search(text), text
        page.click("#tm-next")
        row.hover()
        row.locator("[data-act='drop']").click()
        assert _data(page, "items") == ""
    live.check_clean()


def test_terminal_zoom_keeps_panes_together(live):  # noqa: F811
    """Кнопка масштаба после курсора в окне осциллятора двигает все окна вместе."""
    page = live.page
    page.add_init_script("""(() => { let lib; window.__charts = [];
        Object.defineProperty(window, 'LightweightCharts', { configurable: true, get: () => lib, set: (v) => { lib = { ...v, createChart: (...a) => { const c = v.createChart(...a); window.__charts.push(c); return c; } }; } });
        localStorage.setItem('finserv.terminal.indicators', '[]'); })()""")
    _open(live)
    page.click("#tm-menu [data-k='indicators']")
    page.click("[data-add='rsi']")
    page.keyboard.press("Escape")
    assert _data(page, "panes") == "1"
    ranges = "() => window.__charts.slice(-2).map((c) => { const r = c.timeScale().getVisibleLogicalRange(); return [Math.round(r.from), Math.round(r.to)]; })"
    before = page.evaluate(ranges)
    page.locator("[data-type='rsi']").hover()
    page.click("[aria-label='Отдалить']")
    page.wait_for_timeout(200)
    after = page.evaluate(ranges)
    assert after[0] == after[1] and after[0][0] < before[0][0], (before, after)
    page.locator("[data-type='rsi']").hover()
    page.evaluate("() => { for (let i = 0; i < 5; i++) document.querySelector('#tm-next').click(); }")
    page.wait_for_timeout(200)
    moved = page.evaluate(ranges)
    assert moved[0] == moved[1] and moved[0][1] == after[0][1] + 5, (after, moved)
    live.check_clean()


def test_terminal_errors_and_sections(live):  # noqa: F811
    for ticker, words in (("IMOEX", "Индекс или облигацию"), ("NOSUCH", "не найдена")):
        live.goto("", f"#/simulator?s={ticker}&sc=covid")
        live.page.wait_for_selector("#tm-note .notice-error", timeout=TIMEOUT)
        assert words in live.page.inner_text("#tm-note") and live.page.locator("#tm-game").is_hidden()
    live.goto("", "#/simulator?s=IMOEX&sc=covid")
    live.page.wait_for_selector("#tm-note .notice-error", timeout=TIMEOUT)
    live.goto("", "#/simulator?s=SBER&sc=covid")
    live.page.wait_for_function(READY, timeout=TIMEOUT)
    assert live.page.inner_text("#tm-note") == ""      # прежняя ошибка не висит под новой игрой
    live.page.click("#panel-terminal .sim-tabs a >> nth=1")
    live.page.wait_for_function("() => !document.querySelector('#panel-simulator').hidden", timeout=TIMEOUT)
    live.check_clean()


def test_terminal_hourly_candles(live):  # noqa: F811
    day = iss_fake.ohlc("SBER").index[-iss_fake.HOURLY_DAYS + 5].date().isoformat()
    page = _open(live, f"#/simulator?s=SBER&tf=60&d={day}")
    assert _data(page, "last") < day
    page.click("#tm-next")
    assert _data(page, "last") == f"{day} {iss_fake.HOURS[0]}:00"
    live.check_clean()


def test_terminal_phone_and_demo(browser, server, demo):  # noqa: F811
    s = Session(browser, server, live=True, width=375)
    try:
        page = _open(s)
        page.click("#tm-buy")
        for key in ("scenarios", "challenge", "lessons", "draw"):
            page.click(f"#tm-menu [data-k='{key}']")
            assert page.evaluate("() => document.documentElement.scrollWidth") <= 375, key
        page.click("#tm-menu [data-k='indicators']")
        for key in ("rsi", "macd"):
            page.click(f"[data-add='{key}']")
        page.keyboard.press("Escape")
        assert page.evaluate("() => document.documentElement.scrollWidth") <= 375 and _data(page, "panes") == "2"
        for key in ("stats", "backtest"):
            page.click(f"#tm-tabs [data-k='{key}']")
            assert page.evaluate("() => document.documentElement.scrollWidth") <= 375, key
        assert json.loads(page.evaluate("() => localStorage.getItem('finserv.terminal.v1')"))["s"]["positions"]
        s.check_clean()
    finally:
        s.close()
    demo.goto("?demo=1", "#/simulator")
    demo.page.wait_for_selector("#tm-note .notice", timeout=TIMEOUT)
    assert "демо-режиме их нет" in demo.page.inner_text("#tm-note")
    demo.check_clean()
