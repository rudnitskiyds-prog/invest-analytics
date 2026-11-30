"""Витрина вкладов (web/CONTRACT.md, «Вклады»): формулы core/analytics/deposits.py, разбор страниц агрегаторов
core/data/deposits_sources.py на фикстурах tests/fixtures/deposits/, нормализация и объединение дублей,
шаг сборщика deposits (scripts/collect_data.py), контракт public/data/deposits.json. Сеть не нужна:
HTTP-сессии — фейковые, _sleep подменяется."""
from __future__ import annotations

import datetime as dt
import json
import math
import re
from pathlib import Path

import pytest
import requests

from core.analytics import deposits as dep
from core.data import deposits_sources as ds
from scripts import collect_data as cd

ROOT = Path(__file__).resolve().parent.parent
FIX = ROOT / "tests" / "fixtures" / "deposits"
PUBLIC = ROOT / "public" / "data" / "deposits.json"


def _iso_days_ago(days: float) -> str:
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)).isoformat(timespec="seconds")


def _fx(name: str):
    text = (FIX / name).read_text(encoding="utf-8")
    return json.loads(text) if name.endswith(".json") else text


# ================================================================ формулы
def test_no_capitalization_eff_simple_equals_rate():
    for rate, term in [(0.16, 181), (0.145, 91), (0.1, 1), (0.08, 1095), (0.0, 30)]:
        assert dep.growth_factor(rate, term, "none") == pytest.approx(1 + rate * term / 365, abs=1e-15)
        assert dep.effective_rate_simple(rate, term, "none") == pytest.approx(rate, abs=1e-12)


def test_annual_capitalization_one_year_apy_equals_rate():
    for rate in (0.05, 0.16, 0.3):
        assert dep.growth_factor(rate, 365, "annual") == pytest.approx(1 + rate, abs=1e-15)
        assert dep.effective_rate_apy(rate, 365, "annual") == pytest.approx(rate, abs=1e-12)
        assert dep.effective_rate_simple(rate, 365, "annual") == pytest.approx(rate, abs=1e-12)
        # ровно год: APY = эфф. за срок при любой капитализации
        for cap in dep.CAP_PER_YEAR:
            assert dep.effective_rate_apy(rate, 365, cap) == pytest.approx(dep.effective_rate_simple(rate, 365, cap), abs=1e-12)


def test_monthly_181_days_16_pct_example():
    """Пример методики, пересчитанный независимо: T = 181/365, m·T = 12·181/365 = 5,950685…,
    G = exp(m·T·ln(1 + 0,16/12)) = 1,0820076; eff = 0,0820076/0,4958904 = 16,537 %;
    APY = exp(ln G·365/181) − 1 = 17,227 %; доход 500 000·0,0820076 = 41 003,78 ₽."""
    T = 181 / 365
    G = math.exp(12 * T * math.log(1 + 0.16 / 12))
    assert G == pytest.approx(1.0820076, abs=5e-8)
    assert dep.growth_factor(0.16, 181, "monthly") == pytest.approx(G, rel=1e-13)
    assert dep.effective_rate_simple(0.16, 181, "monthly") == pytest.approx((G - 1) / T, rel=1e-12)
    assert round(dep.effective_rate_simple(0.16, 181, "monthly") * 100, 2) == 16.54
    assert dep.effective_rate_apy(0.16, 181, "monthly") == pytest.approx(math.exp(math.log(G) / T) - 1, rel=1e-12)
    assert round(dep.effective_rate_apy(0.16, 181, "monthly") * 100, 2) == 17.23
    assert dep.deposit_income(500_000, 0.16, 181, "monthly") == pytest.approx(41_003.78, abs=0.01)
    assert round(dep.deposit_income(500_000, 0.16, 181, "monthly")) == 41_004
    # тот же вклад без капитализации (вторая половина примера в методике)
    assert round(dep.deposit_income(500_000, 0.16, 181, "none")) == 39_671
    assert round(dep.effective_rate_apy(0.16, 181, "none") * 100, 2) == 16.65


def test_fractional_compounding_periods_not_rounded():
    # 45 дней, ежемесячно: m·T = 1,479… — не 1 и не 2 периода
    mt = 12 * 45 / 365
    G = (1 + 0.12 / 12) ** mt
    assert dep.growth_factor(0.12, 45, "monthly") == pytest.approx(G, rel=1e-14)
    assert dep.growth_factor(0.12, 45, "monthly") != pytest.approx(1.01, abs=1e-6)
    assert dep.growth_factor(0.12, 45, "monthly") != pytest.approx(1.01 ** 2, abs=1e-6)
    # 100 дней, ежеквартально: m·T = 1,0959
    assert dep.growth_factor(0.2, 100, "quarterly") == pytest.approx(1.05 ** (400 / 365), rel=1e-14)
    # срок короче периода капитализации: степень < 1, G меньше простых процентов (контракт — без округления)
    assert dep.growth_factor(0.12, 15, "monthly") == pytest.approx(1.01 ** (180 / 365), rel=1e-14)
    assert dep.growth_factor(0.12, 15, "monthly") < dep.growth_factor(0.12, 15, "none")


def test_daily_capitalization_values():
    # 1 день ежедневно: ровно один период
    assert dep.growth_factor(0.365, 1, "daily") == pytest.approx(1.001, abs=1e-15)
    assert dep.effective_rate_simple(0.365, 1, "daily") == pytest.approx(0.365, abs=1e-12)
    # год ежедневно: (1 + r/365)^365
    assert dep.effective_rate_apy(0.16, 365, "daily") == pytest.approx((1 + 0.16 / 365) ** 365 - 1, rel=1e-12)


def test_more_frequent_capitalization_gives_more():
    vals = [dep.growth_factor(0.15, 730, c) for c in ("none", "annual", "semiannual", "quarterly", "monthly", "daily")]
    assert vals == sorted(vals) and len(set(vals)) == len(vals)


def test_zero_rate_zero_income():
    for cap in dep.CAP_PER_YEAR:
        assert dep.growth_factor(0.0, 181, cap) == 1.0
        assert dep.deposit_income(1_000_000, 0.0, 181, cap) == 0.0
        assert dep.effective_rate_apy(0.0, 181, cap) == 0.0


@pytest.mark.parametrize("term", [0, -1, -365, 0.0])
def test_nonpositive_term_raises(term):
    for fn in (dep.growth_factor, dep.effective_rate_simple, dep.effective_rate_apy):
        with pytest.raises(ValueError):
            fn(0.1, term, "monthly")
        with pytest.raises(ValueError):
            fn(0.1, term, "none")
    with pytest.raises(ValueError):
        dep.deposit_income(1000, 0.1, term, "none")


@pytest.mark.parametrize("cap", ["weekly", "", None, "Monthly", "MONTHLY"])
def test_unknown_capitalization_raises(cap):
    for fn in (dep.growth_factor, dep.effective_rate_simple, dep.effective_rate_apy):
        with pytest.raises(ValueError):
            fn(0.1, 91, cap)
    with pytest.raises(ValueError):
        dep.deposit_income(1000, 0.1, 91, cap)


def test_cap_per_year_contract():
    assert dep.CAP_PER_YEAR == {"daily": 365, "monthly": 12, "quarterly": 4, "semiannual": 2, "annual": 1, "none": 0}


def test_deposits_reference_is_up_to_date():
    """Эталон паритета JS (tests/fixtures/deposits_reference.json) совпадает с Python. Упал — правились формулы:
    python -m tests.web.make_deposits_reference и проверить web/lib/deposits.js."""
    from tests.web import make_deposits_reference as gen
    stored = json.loads(gen.OUT.read_text(encoding="utf-8"))
    fresh = json.loads(json.dumps(gen.build(), ensure_ascii=False, allow_nan=False))
    assert stored.keys() == fresh.keys()
    assert stored["cap_per_year"] == fresh["cap_per_year"]
    assert len(stored["cases"]) == len(fresh["cases"])
    for a, b in zip(fresh["cases"], stored["cases"]):
        assert a.keys() == b.keys()
        for k in a:
            if isinstance(a[k], float):
                assert math.isclose(a[k], b[k], rel_tol=1e-12, abs_tol=1e-12), (k, a, b)
            else:
                assert a[k] == b[k], (k, a, b)


# ================================================================ помощники
def test_slug_bank_key_name_key():
    assert dep.slug("Лучший %") == "luchshiy"
    assert dep.slug("Сбербанк") == "sberbank"
    assert dep.slug("Надёжный") == "nadezhnyy"
    assert dep.slug("") == "x" and dep.slug(None) == "x"
    assert dep.bank_key("ПАО Сбербанк") == dep.bank_key("Сбербанк России") == dep.bank_key("СБЕРБАНК") == "сбер"
    assert dep.bank_key("Газпромбанк") == dep.bank_key("АО «Газпромбанк»") == dep.bank_key("ГПБ") == "газпром"
    assert dep.bank_key("ДОМ.РФ Банк") == dep.bank_key("АО «Банк ДОМ.РФ»") == dep.bank_key("ДОМ.РФ")
    assert dep.bank_key("Ozon Банк") == dep.bank_key("ООО «ОЗОН Банк»")
    assert dep.bank_key("Т-Банк") == dep.bank_key("Тинькофф Банк")
    assert dep.bank_key("Банк") is None and dep.bank_key(None) is None
    assert dep.name_key("Вклад «Надёжный»") == dep.name_key("надежный") == "надежный"
    assert dep.name_key("Лучший %") == dep.name_key("Лучший")


def test_amount_and_pct_helpers():
    assert dep._amount(9_999_999_999_999.99) is None
    assert dep._amount("9 999 999 999 999,99") is None
    assert dep._amount("9\xa0999\xa0999\xa0999\xa0999,99") is None
    assert dep._amount(1e11) is None
    assert dep._amount(1_499_999.99) == 1_499_999.99
    assert dep._amount("30 000") == 30_000 and isinstance(dep._amount(30000.0), int)
    assert dep._amount(0) is None and dep._amount(-5) is None and dep._amount("abc") is None
    assert dep._pct(14.5) == 0.145 and dep._pct("13,7") == 0.137
    assert dep._pct(0) is None and dep._pct(61) is None and dep._pct(None) is None


def test_days_notation():
    assert dep._days("91d") == 91
    assert dep._days("1m") == 30 and dep._days("6m") == 182 and dep._days("1y") == 365 and dep._days("3y") == 1095
    assert dep._days(181) == 181 and dep._days(0) is None and dep._days("abc") is None


def test_days_composite_notation_1y6m():
    """Банки.ру пишет сроки и составными: «1y6m» (Сбербанк «Лучший %» в banki_list.json) = 548 дней.
    Сейчас _days такую запись не понимает -> срок молча теряется (см. test_normalize_banki_composite_term)."""
    assert dep._days("1y6m") == 548


def test_period_and_payout_codes():
    assert dep.period_code("ежемесячно") == "monthly"
    assert dep.period_code("MONTHLY") == "monthly"
    assert dep.period_code("раз в полгода") == "semiannual"
    assert dep.period_code("ежеквартально") == "quarterly"
    assert dep.period_code("ежедневно") == "daily"
    assert dep.period_code("в конце срока") is None
    assert dep.payout_code("в конце срока") == "end"
    assert dep.payout_code("IN_THE_END") == "end"
    assert dep.payout_code("ежемесячно") == "monthly"
    assert dep.payout_code("ежедневно") is None
    assert dep.payout_code(None) is None


# ================================================================ разбор страниц (фикстуры)
def test_sravni_list_fixture():
    items = ds.sravni_items(_fx("sravni_list.json"))
    assert len(items) == 5
    assert [i["product"]["name"] for i in items][:2] == ["Мой Дом", "Срочный"]


def test_sravni_page_fixture():
    payload = ds.sravni_payload_from_html(_fx("sravni_page.html"))
    items = ds.sravni_items(payload)
    assert [i["bankDetail"]["bankName"] for i in items] == ["ДОМ.РФ Банк", "Ozon Банк", "БСПБ"]


@pytest.mark.parametrize("page", [
    "", "<html>нет данных</html>",
    '<script id="__NEXT_DATA__" type="application/json">{не json</script>',
    '<script id="__NEXT_DATA__">{"props": {"initialReduxState": {"api": {"queries": {"banks()": {"data": {}}}}}}}</script>',
])
def test_sravni_page_errors(page):
    with pytest.raises(ds.DepositsSourceError):
        ds.sravni_payload_from_html(page)


@pytest.mark.parametrize("payload", [None, [], {}, {"data": "x"}])
def test_sravni_items_errors(payload):
    with pytest.raises(ds.DepositsSourceError):
        ds.sravni_items(payload)


def test_banki_list_fixture():
    rows = ds.banki_rows(_fx("banki_list.json"))
    assert [r["bank_name"] for r in rows] == ["БыстроБанк", "Банк Жилищного Финансирования", "Норвик Банк", "Сбербанк"]


def test_banki_page_fixture():
    payload = ds.banki_payload_from_html(_fx("banki_page.html"))
    assert "defaultOffersResults" in payload
    rows = ds.banki_rows(payload)
    assert [r["product_name"] for r in rows] == ["Лидер 3", "Лидер 6", "Быстрый доход", "Быстрый доход"]


def test_banki_errors():
    with pytest.raises(ds.DepositsSourceError):
        ds.banki_payload_from_html("<div data-module=\"other\" data-module-options=\"{}\"></div>")
    with pytest.raises(ds.DepositsSourceError):
        ds.banki_payload_from_html('<div data-module="offers-group-list-container" data-module-options="{bad"></div>')
    for bad in (None, [], {"grouped_table": "x"}, {"defaultOffersResults": {}}):
        with pytest.raises(ds.DepositsSourceError):
            ds.banki_rows(bad)
    assert ds.banki_rows({"grouped_table": []}) == []


def test_finuslugi_page_fixture():
    text = ds.flight_text(_fx("finuslugi_page.html"))
    assert '"banks":' in text
    banks = ds.finuslugi_banks_from_html(_fx("finuslugi_page.html"))
    assert [b["name"] for b in banks] == ["ЛОКО-Банк", "ДОМ.РФ Банк", "Московский Кредитный Банк", "Альфа-Банк", "Свой Банк"]
    assert banks[0]["license"] == "2707" and banks[0]["bic"] == "44525161"


def test_flight_text_concatenates_chunks():
    page = ('<script>self.__next_f.push([1,"ab"])</script><script>self.__next_f.push([0])</script>'
            '<script>self.__next_f.push([1,"c\\"d"])</script><script>self.__next_f.push([1, broken])</script>')
    assert ds.flight_text(page) == 'abc"d'
    assert ds.flight_text("") == ""


def test_finuslugi_errors():
    with pytest.raises(ds.DepositsSourceError):
        ds.finuslugi_banks_from_html("<html></html>")
    with pytest.raises(ds.DepositsSourceError):
        ds.finuslugi_banks_from_html('<script>self.__next_f.push([1,"\\"banks\\":[{\\"name\\":\\"x\\"}]"])</script>')
    for bad in (None, {}, {"products": {}}):
        with pytest.raises(ds.DepositsSourceError):
            ds.finuslugi_products(bad)


def test_finuslugi_active_fixture():
    products = ds.finuslugi_products(_fx("finuslugi_active.json"))
    assert len(products) == 7


# ================================================================ нормализация
def test_normalize_sravni_fixture():
    recs = dep.normalize_sravni(ds.sravni_items(_fx("sravni_list.json")))
    by = {r["bank"]: r for r in recs}
    # накопительный счёт Яндекс Банка (depositType accumulative) отброшен
    assert list(by) == ["ДОМ.РФ Банк", "Ozon Банк", "БСПБ", "МТС Банк"]
    dom = by["ДОМ.РФ Банк"]
    assert (dom["rate"], dom["term_days"], dom["capitalization"]) == (0.145, 91, "none")
    assert dom["new_clients_only"] is True and dom["conditions"] == ["Для новых клиентов"]
    assert dom["sources"] == [{"id": "sravni", "url": "https://www.sravni.ru/bank/bank-domrf/vklad/moy-dom/", "rate": 0.145}]
    assert dom["_inn"] == "7725038124" and dom["online"] is True
    assert dom["amount_min"] is None and dom["amount_max"] is None
    # с капитализацией: номинальной ставки нет -> rate None, ставка Сравни — только в sources[]
    ozon = by["Ozon Банк"]
    assert ozon["rate"] is None and ozon["capitalization"] is None
    assert ozon["sources"][0]["rate"] == 0.137 and ozon["replenish"] is True
    assert by["БСПБ"]["online"] is False and by["БСПБ"]["name"] == "Пенсионный"     # имя без хвостового пробела
    assert by["МТС Банк"]["conditions"] == ["Льготное досрочное расторжение"]


def test_normalize_sravni_skips_bad_items():
    good = {"product": {"name": "А", "depositType": "deposit", "seedPeriodDays": 91, "alias": "a",
                        "details": [{"type": "rate", "value": 10}]},
            "bankDetail": {"bankName": "Банк Х", "alias": "x"}, "tags": []}
    no_rate = {**good, "product": {**good["product"], "details": []}}
    saving = {**good, "product": {**good["product"], "depositType": "accumulative"}}
    no_term = {**good, "product": {**good["product"], "seedPeriodDays": None}}
    no_type = {**good, "product": {k: v for k, v in good["product"].items() if k != "depositType"}}
    recs = dep.normalize_sravni([good, no_rate, saving, no_term, no_type, "мусор", None])
    assert len(recs) == 2 and all(r["rate"] == 0.1 for r in recs)
    assert recs[0]["sources"][0]["url"] == "https://www.sravni.ru/bank/x/vklad/a/"
    assert dep.normalize_sravni(None) == []


def test_normalize_banki_fixture_rates_table_expanded():
    recs = dep.normalize_banki(ds.banki_rows(_fx("banki_list.json")))
    bystro = [r for r in recs if r["bank"] == "БыстроБанк"]
    assert [(r["term_days"], r["rate"]) for r in bystro] == [(120, 0.142), (181, 0.142), (366, 0.136)]
    assert all(r["capitalization"] == "none" and r["payout"] == "end" and r["amount_min"] == 10000
               and r["amount_max"] is None and r["_license"] == "1745" and r["new_clients_only"] is True for r in bystro)
    assert bystro[0]["sources"][0]["url"].startswith("https://www.banki.ru/")
    # «по выбору клиента»: капитализация + выплата и пометка в условиях
    bzhf = [r for r in recs if r["bank"] == "Банк Жилищного Финансирования"]
    assert [r["term_days"] for r in bzhf] == [370, 550, 730, 1110]
    assert all(r["capitalization"] == "monthly" and r["payout"] == "monthly" for r in bzhf)
    assert "Капитализация — по выбору клиента" in bzhf[0]["conditions"]
    norvik = [r for r in recs if r["bank"] == "Норвик Банк"]
    assert [(r["term_days"], r["rate"], r["capitalization"], r["payout"], r["amount_max"]) for r in norvik] == \
        [(1825, 0.0505, "semiannual", None, 5_000_000)]
    sber = {r["term_days"]: r["rate"] for r in recs if r["bank"] == "Сбербанк"}
    assert sber[30] == 0.124 and sber[91] == 0.1325 and sber[182] == 0.131 and sber[365] == 0.095 and sber[1095] == 0.0595


def test_normalize_banki_composite_term():
    """rates_table Сбербанка содержит срок «1y6m» (ставка 7,85 %) — он должен стать записью на 548 дней."""
    recs = dep.normalize_banki(ds.banki_rows(_fx("banki_list.json")))
    sber = {r["term_days"]: r["rate"] for r in recs if r["bank"] == "Сбербанк"}
    assert len(sber) == 15, sorted(sber)
    assert sber.get(548) == 0.0785


def test_normalize_banki_page_fixture():
    recs = dep.normalize_banki(ds.banki_rows(ds.banki_payload_from_html(_fx("banki_page.html"))))
    assert [(r["name"], r["term_days"], r["rate"]) for r in recs] == [
        ("Лидер 3", 91, 0.139), ("Лидер 6", 181, 0.135), ("Быстрый доход", 93, 0.14), ("Быстрый доход", 182, 0.14)]


def _banki_row(**kw):
    row = {"bank_name": "Банк Тест", "product_name": "Тестовый", "currency_code": "RUB", "bank_licence": "0042",
           "capitalization": {"id": 3, "name": "нет"}, "payment_period_list": {"1": "в конце срока"},
           "rates_extremum": {"rates_table": [{"rate": 15, "from_notation": "91d"}], "min_amount": 1000, "max_amount": None}}
    row.update(kw)
    return row


def test_normalize_banki_filters_currency_and_saving_accounts():
    recs = dep.normalize_banki([
        _banki_row(), _banki_row(currency_code="USD"), _banki_row(is_saving_account=True),
        _banki_row(capitalization={"id": 1, "name": "есть"}, capitalization_periods=None, payment_period_list={}),
        "мусор",
    ])
    assert len(recs) == 1
    assert recs[0]["_license"] == "42"          # ведущие нули лицензии убраны (склейка)
    assert recs[0]["amount_min"] == 1000


def test_normalize_banki_without_rates_table_uses_row_rate():
    recs = dep.normalize_banki([_banki_row(rates_extremum=None, rate_max=12.5, period_from=181, amount_from=5000, amount_to=1e12)])
    assert [(r["term_days"], r["rate"], r["amount_min"], r["amount_max"]) for r in recs] == [(181, 0.125, 5000, None)]


def test_normalize_banki_capitalization_period_fallback_to_payout():
    recs = dep.normalize_banki([_banki_row(capitalization={"id": 1, "name": "есть"}, capitalization_periods={},
                                           payment_period_list={"3": "ежеквартально"})])
    assert recs[0]["capitalization"] == "quarterly" and recs[0]["payout"] is None


def test_normalize_finuslugi_fixture():
    products = ds.finuslugi_products(_fx("finuslugi_active.json"))
    banks = ds.finuslugi_banks_from_html(_fx("finuslugi_page.html"))
    recs = dep.normalize_finuslugi(products, banks)
    names = {r["name"] for r in recs}
    assert "МКБ. Накопительный счет" not in names            # накопительный счёт отброшен
    assert "Региональный (без Москвы)" not in names          # regions без 77 — отброшен
    assert len(recs) == 13
    alfa = [r for r in recs if r["name"] == "Альфа-Вклад Капитал"]
    assert [(r["term_days"], r["rate"]) for r in alfa] == [(92, 0.1216), (184, 0.1224), (276, 0.1167)]
    # «без ограничения» 9 999 999 999 999,99 -> None
    assert all(r["amount_max"] is None and r["amount_min"] == 50000 for r in alfa)
    assert all(r["capitalization"] == "monthly" and r["payout"] is None for r in alfa)
    assert alfa[0]["bank"] == "Альфа-Банк" and alfa[0]["_license"] == "1326"
    assert alfa[0]["_logo"].startswith("https://assets.finuslugi.ru/")
    loko = next(r for r in recs if r["bank"] == "ЛОКО-Банк")
    assert loko["new_clients_only"] is True and "Промо для новых клиентов Финуслуг" in loko["conditions"]
    assert (loko["rate"], loko["amount_min"], loko["amount_max"]) == (0.16, 100_000, 600_000)
    dom = [r for r in recs if r["bank"] == "ДОМ.РФ Банк"]
    # две строки сетки сумм на срок -> одна запись: amount_min — минимум, amount_max — максимум
    assert [(r["term_days"], r["amount_min"], r["amount_max"]) for r in dom][:1] == [(31, 10_000, 15_000_000)]
    mkb = next(r for r in recs if r["name"] == "МКБ. Перспектива")
    assert "Плавающая ставка" in mkb["conditions"]
    assert all(r["online"] is True and r["sources"][0]["url"].startswith("https://finuslugi.ru/vklady/") for r in recs)


def test_normalize_finuslugi_without_bank_directory():
    products = ds.finuslugi_products(_fx("finuslugi_active.json"))
    recs = dep.normalize_finuslugi(products)
    assert len(recs) == 13
    assert {r["bank"] for r in recs} >= {"Альфа-Банк", "Свой Банк", "ЛОКО-Банк", "ДОМ.РФ"}
    assert all(r["_license"] is None for r in recs)


def _fu_product(**kw):
    p = {"name": "Вклад Ф", "bic": "044525000", "bankDisplayName": "Банк Ф", "active": True,
         "options": [{"duration": {"duration": "DAY", "minimum": 91},
                      "interestPayments": [{"method": "PAYMENT", "periods": [{"type": "IN_THE_END"}]}],
                      "currencies": [{"currency": "RUB", "rates": [
                          {"minimumPeriod": {"type": "DAY", "value": 91}, "minimumRate": 10, "maximumRate": 10,
                           "minimumAmount": 10000, "maximumAmount": 999999.99},
                          {"minimumPeriod": {"type": "DAY", "value": 91}, "minimumRate": 11, "maximumRate": 12,
                           "minimumAmount": 1000000, "maximumAmount": 9999999999999.99}]},
                          {"currency": "USD", "rates": [{"minimumPeriod": {"type": "DAY", "value": 91}, "maximumRate": 3}]}]}]}
    p.update(kw)
    return p


def test_normalize_finuslugi_region_filter_and_grid():
    recs = dep.normalize_finuslugi([
        _fu_product(regions=[77, 50]), _fu_product(regions=[50], name="Подмосковный"),
        _fu_product(regions=[], name="Все регионы"), _fu_product(archive=True, name="Архив"),
    ])
    assert [r["name"] for r in recs] == ["Вклад Ф", "Все регионы"]
    r = recs[0]
    assert (r["rate"], r["rate_min"], r["amount_min"], r["amount_max"]) == (0.12, 0.1, 10_000, 999_999.99)
    assert r["payout"] == "end" and r["capitalization"] == "none"


# ================================================================ объединение
def _rec(source, bank, name="Старт", term=91, rate=0.15, *, src_rate=None, license=None, inn=None, names=(), **kw):
    fields = {"capitalization": "none", **kw}
    r = dep._record(source, bank=bank, name=name, term_days=term, rate=rate, source_rate=src_rate,
                    url=f"https://{source}.example/{dep.slug(bank)}/{dep.slug(name)}", license=license, inn=inn,
                    bank_names=names, **fields)
    assert r is not None
    return r


def test_merge_by_license():
    rows = dep.merge_deposits([
        _rec("banki", "Альфа-Банк", license="1326", rate=0.15),
        _rec("finuslugi", "Совсем другое имя", license="01326", rate=0.149),
    ])
    assert len(rows) == 1
    assert [s["id"] for s in rows[0]["sources"]] == ["banki", "finuslugi"]
    assert rows[0]["rate"] == 0.15 and rows[0]["rate_mismatch"] is False


def test_merge_by_inn_and_transitive():
    rows = dep.merge_deposits([
        _rec("sravni", "Ozon Банк", inn="9703077050", rate=0.16),
        _rec("banki", "Банк Пэй", inn="9703077050", license="3542", rate=0.16),     # тот же ИНН
        _rec("finuslugi", "Финуслуги-имя", license="3542", rate=0.16),              # через лицензию банки
    ])
    assert len(rows) == 1 and len(rows[0]["sources"]) == 3
    # название, ИНН и логотип банка — с приоритетом Сравни
    assert rows[0]["bank"] == "Ozon Банк" and rows[0]["bank_inn"] == "9703077050"


def test_merge_by_bank_name():
    rows = dep.merge_deposits([
        _rec("sravni", "Сбербанк", name="Лучший %", rate=0.16),
        _rec("banki", "ПАО Сбербанк", name="Вклад «Лучший»", rate=0.165),
        _rec("finuslugi", "Сбербанк России", name="ЛУЧШИЙ", rate=0.1655),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert r["rate"] == 0.165                                    # ставка Банки.ру — первый по приоритету
    assert r["rate_mismatch"] is True                            # Сравни 0,16 отличается от 0,165 > 0,1 п.п.
    assert r["bank"] == "Сбербанк" and r["name"] == "Вклад «Лучший»"   # имя вклада — по приоритету Банки.ру
    assert {s["id"]: s["rate"] for s in r["sources"]} == {"sravni": 0.16, "banki": 0.165, "finuslugi": 0.1655}


def test_merge_different_terms_and_banks_not_glued():
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", term=91), _rec("banki", "Банк А", term=181),
        _rec("finuslugi", "Банк Б", term=91),
    ])
    assert len(rows) == 3


@pytest.mark.parametrize("a,b,mismatch", [
    (0.15, 0.1489, True),     # 0,11 п.п.
    (0.15, 0.1491, False),    # 0,09 п.п.
    (0.15, 0.149, False),     # ровно 0,1 п.п. — не «больше»
    (0.15, 0.15, False),
    (0.15, 0.1511, True),     # ставка Сравни выше на 0,11 п.п.
])
def test_rate_mismatch_threshold(a, b, mismatch):
    """Банки.ру + Сравни (номинальная): rate — Банки.ру, расхождение — > 0,1 п.п. (Финуслуги — по своему правилу,
    см. test_finuslugi_*)."""
    rows = dep.merge_deposits([_rec("banki", "Банк А", rate=a), _rec("sravni", "Банк А", rate=b)])
    assert len(rows) == 1
    assert rows[0]["rate_mismatch"] is mismatch and rows[0]["rate"] == a and rows[0]["via"] is None


def test_merge_one_source_several_records_no_mismatch():
    # один источник, две строки сетки на один срок — не «расхождение источников»
    rows = dep.merge_deposits([_rec("banki", "Банк А", rate=0.15), _rec("banki", "Банк А", rate=0.14)])
    assert len(rows) == 1 and rows[0]["rate"] == 0.15 and rows[0]["rate_mismatch"] is False
    assert rows[0]["sources"] == [{"id": "banki", "url": "https://banki.example/bank-a/start", "rate": 0.15}]


def test_merge_sravni_capitalized_only_is_dropped():
    recs = dep.normalize_sravni(ds.sravni_items(_fx("sravni_list.json")))
    rows = dep.merge_deposits(recs)
    assert "Ozon Банк" not in {r["bank"] for r in rows}
    assert len(rows) == 3
    assert dep.merge_deposits([_rec("sravni", "Банк А", rate=None, src_rate=0.17, capitalization=None)]) == []


def test_merge_sravni_capitalized_with_nominal_source():
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=None, src_rate=0.17, capitalization=None),
        _rec("banki", "Банк А", rate=0.16, capitalization="monthly"),
    ])
    assert len(rows) == 1
    r = rows[0]
    # ставка Сравни (эффективная) не входит ни в rate, ни в расхождение
    assert r["rate"] == 0.16 and r["rate_mismatch"] is False and r["capitalization"] == "monthly"
    assert {s["id"]: s["rate"] for s in r["sources"]} == {"sravni": 0.17, "banki": 0.16}


def test_merge_conditions_amounts_rate_min():
    """rate, rate_min, amount_min/amount_max — ведущей записи (Банки.ру), даже если у Сравни ставка выше
    и границы сумм шире; условия — по приоритету Банки.ру, пустое значение — от следующего."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.15, rate_min=0.12, amount_min=10_000, amount_max=1_000_000,
             payout="end", replenish=False, conditions=["Промо"]),
        _rec("banki", "Банк А", rate=0.14, rate_min=0.13, amount_min=50_000, amount_max=None,
             payout="monthly", replenish=None, conditions=["На новые деньги", "Промо"]),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["rate"], r["rate_min"], r["amount_min"]) == (0.14, 0.13, 50_000)
    assert r["amount_max"] == 1_000_000        # у ведущей записи нет — первое известное у остальных
    assert r["rate_mismatch"] is True          # 0,15 против 0,14
    assert r["payout"] == "monthly"            # приоритет Банки.ру
    assert r["replenish"] is False             # у Банки.ру None -> следующий по приоритету
    assert r["conditions"] == ["На новые деньги", "Промо"]


def test_merge_ids_unique_and_fields_exact():
    recs = [
        _rec("banki", "Банк", license="1"), _rec("banki", "Банк", license="2"),   # bank_key None, разные лицензии
        _rec("banki", "Банк А", name="Старт", term=91), _rec("banki", "Банк А", name="Старт", term=181),
        _rec("finuslugi", "Банк Б", name="Надёжный", term=31),
    ]
    rows = dep.merge_deposits(recs)
    ids = [r["id"] for r in rows]
    assert len(ids) == len(set(ids)) == 5
    assert "bank-start-91" in ids and "bank-start-91-2" in ids
    assert "bank-a-start-91" in ids and "bank-b-nadezhnyy-31" in ids
    for r in rows:
        assert list(r) == dep.FIELDS
        assert not any(k.startswith("_") for k in r)
    # сортировка: банк, вклад, срок
    assert [(r["bank"], r["term_days"]) for r in rows][2:4] == [("Банк А", 91), ("Банк А", 181)]


def test_merge_all_fixtures_contract():
    recs = (dep.normalize_sravni(ds.sravni_items(_fx("sravni_list.json")))
            + dep.normalize_banki(ds.banki_rows(_fx("banki_list.json")))
            + dep.normalize_banki(ds.banki_rows(ds.banki_payload_from_html(_fx("banki_page.html"))))
            + dep.normalize_finuslugi(ds.finuslugi_products(_fx("finuslugi_active.json")),
                                      ds.finuslugi_banks_from_html(_fx("finuslugi_page.html"))))
    rows = dep.merge_deposits(recs)
    assert len(rows) > 30
    _check_rows(rows)
    # ДОМ.РФ: Сравни («ДОМ.РФ Банк», ИНН) и Финуслуги («ДОМ.РФ Банк», лицензия) — один банк
    dom = {r["bank"] for r in rows if "ДОМ.РФ" in r["bank"]}
    assert dom == {"ДОМ.РФ Банк"}
    assert {r["bank_inn"] for r in rows if r["bank"] == "ДОМ.РФ Банк"} == {"7725038124"}


def test_merge_empty():
    assert dep.merge_deposits([]) == [] and dep.merge_deposits(None) == []


# ================================================================ контракт deposits.json
ROW_TYPES = {
    "id": (str,), "bank": (str,), "bank_inn": (str, type(None)), "bank_logo": (str, type(None)), "name": (str,),
    "term_days": (int,), "rate": (float, int), "rate_min": (float, int, type(None)),
    "amount_min": (int, float, type(None)), "amount_max": (int, float, type(None)),
    "capitalization": (str,), "payout": (str, type(None)), "replenish": (bool, type(None)),
    "withdraw": (bool, type(None)), "early_close": (str, type(None)), "online": (bool, type(None)),
    "new_clients_only": (bool, type(None)), "conditions": (list,), "sources": (list,), "rate_mismatch": (bool,),
}


LOCAL_LOGO = re.compile(r"img/banks/[a-z0-9-]+\.(svg|png|jpg|webp)")


def _check_rows(rows, web_dir=None):
    """Строки по контракту. web_dir=None — стадия merge (bank_logo — https-URL агрегатора или None);
    иначе — файл сборщика: bank_logo — None или путь img/banks/<slug>.<ext>, файл существует в web_dir."""
    ids = set()
    for r in rows:
        assert list(r) == dep.FIELDS, r.get("id")
        for k, types in ROW_TYPES.items():
            assert isinstance(r[k], types), (r["id"], k, r[k])
            if bool not in types:
                assert not isinstance(r[k], bool), (r["id"], k, r[k])
        assert r["id"] not in ids, f"дубль id {r['id']}"
        ids.add(r["id"])
        assert re.fullmatch(r"[a-z0-9-]+", r["id"]), r["id"]
        assert not isinstance(r["term_days"], bool) and 0 < r["term_days"] <= dep.TERM_MAX
        assert 0 < r["rate"] < 1, (r["id"], r["rate"])
        if r["rate_min"] is not None:
            assert 0 < r["rate_min"] <= r["rate"], r["id"]
        assert r["capitalization"] in dep.CAP_PER_YEAR
        assert r["payout"] in (None, *dep.PAYOUTS)
        assert r["early_close"] in (None, "rate_kept", "reduced")
        assert r["via"] in (None, "finuslugi"), (r["id"], r["via"])
        if r["via"] == "finuslugi":
            assert all(x["id"] == "finuslugi" for x in r["sources"] if x.get("rate_kind") != "effective"), r["id"]
        assert r["id"].endswith("-finuslugi") <= (r["via"] == "finuslugi"), r["id"]
        if r["amount_min"] is not None and r["amount_max"] is not None:
            assert r["amount_min"] <= r["amount_max"], r["id"]
        for a in (r["amount_min"], r["amount_max"]):
            assert a is None or 0 < a < dep.AMOUNT_UNLIMITED
        assert all(isinstance(c, str) and c for c in r["conditions"])
        if r["bank_logo"] is not None and web_dir is None:
            assert r["bank_logo"].startswith("https://"), r["id"]
        elif r["bank_logo"] is not None:
            assert LOCAL_LOGO.fullmatch(r["bank_logo"]), (r["id"], r["bank_logo"])
            assert (web_dir / r["bank_logo"]).is_file(), (r["id"], r["bank_logo"])
        if r["bank_inn"] is not None:
            assert re.fullmatch(r"\d{10}", r["bank_inn"]), (r["id"], r["bank_inn"])
        assert r["sources"], r["id"]
        src_ids = [s["id"] for s in r["sources"]]
        assert len(src_ids) == len(set(src_ids)) and set(src_ids) <= set(dep.SOURCE_ORDER), r["id"]
        for s in r["sources"]:
            assert {"id", "url", "rate"} <= set(s) <= {"id", "url", "rate", "rate_kind", "capitalization"}, r["id"]
            assert s.get("capitalization", r["capitalization"]) in dep.CAP_PER_YEAR, (r["id"], s)
            assert s.get("rate_kind", "nominal") in ("nominal", "effective"), (r["id"], s)
            if s.get("rate_kind") == "effective":
                assert s["id"] == "sravni", (r["id"], s)
            assert isinstance(s["url"], str) and s["url"].startswith("https://"), (r["id"], s)
            assert isinstance(s["rate"], (int, float)) and 0 < s["rate"] < 1, (r["id"], s)


def _public():
    if not PUBLIC.exists():
        pytest.skip("public/data/deposits.json ещё не собран")
    return dep.unpack_deposits(json.loads(PUBLIC.read_text(encoding="utf-8")))


def test_public_deposits_json_contract():
    d = _public()
    assert set(d) == {"updated", "region", "sources", "data"}
    assert d["region"] == "Москва"
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d([+-]\d\d:\d\d|Z)", d["updated"])
    assert [s["id"] for s in d["sources"]] == ["sravni", "banki", "finuslugi"]
    for s in d["sources"]:
        assert set(s) == {"id", "name", "url", "ok", "count", "updated", "error"}
        assert s["url"].startswith("https://") and isinstance(s["ok"], bool) and isinstance(s["count"], int)
        assert (s["error"] is None) == s["ok"]
        assert s["count"] == sum(any(x["id"] == s["id"] for x in r["sources"]) for r in d["data"])
    assert len(d["data"]) >= 300
    _check_rows(d["data"], web_dir=ROOT / "web")
    assert sum(r["bank_logo"] is not None for r in d["data"]) > len(d["data"]) / 2, "логотипы почти у всех банков"


def test_public_deposits_json_rate_is_lead_nominal_source_rate():
    """rate = ставка первого по приоритету (Банки.ру → Финуслуги → Сравни) источника без rate_kind "effective" и без
    поля capitalization; в строках с капитализацией нет Сравни без rate_kind "effective"; rate_mismatch — любая
    номинальная ставка источника (вкл. с полем capitalization) отличается от rate > 0,1 п.п."""
    d = _public()
    for r in d["data"]:
        by = {s["id"]: s for s in r["sources"]}
        compatible = [by[k] for k in dep.FIELD_PRIORITY
                      if k in by and by[k].get("rate_kind") != "effective" and "capitalization" not in by[k]]
        assert compatible, (r["id"], r["sources"])
        assert abs(compatible[0]["rate"] - r["rate"]) < 1e-9, (r["id"], r["rate"], r["sources"])
        if r["capitalization"] != "none":
            assert not any(s["id"] == "sravni" and s.get("rate_kind") != "effective" for s in r["sources"]), \
                (r["id"], r["sources"])
        for s in r["sources"]:
            if "capitalization" in s:
                assert s["capitalization"] in dep.CAP_PER_YEAR and s["capitalization"] != r["capitalization"], (r["id"], s)
        nominal = [s["rate"] for s in r["sources"] if s.get("rate_kind") != "effective"]
        mism = any(abs(x - r["rate"]) > dep.MISMATCH + 1e-9 for x in nominal)
        assert r["rate_mismatch"] is mism, (r["id"], r["rate"], r["rate_mismatch"], r["sources"])


# ================================================================ сеть источников (фейковая сессия)
class _Resp:
    def __init__(self, status=200, body=None, text=None):
        self.status_code = status
        self._body = body
        self.text = text if text is not None else (json.dumps(body, ensure_ascii=False) if body is not None else "")

    def json(self):
        if self._body is None:
            raise ValueError("not json")
        return self._body


class _Session:
    """Фейковая requests.Session: handler(method, url, kw) -> _Resp | Exception; журнал calls."""

    def __init__(self, handler):
        self.handler = handler
        self.calls = []

    def request(self, method, url, **kw):
        self.calls.append((method, url, kw))
        r = self.handler(method, url, kw)
        if isinstance(r, Exception):
            raise r
        return r


@pytest.fixture
def no_sleep(monkeypatch):
    slept = []
    monkeypatch.setattr(ds, "_sleep", slept.append)
    return slept


def test_request_retries_on_429_and_5xx(no_sleep):
    seq = iter([_Resp(429), _Resp(503), _Resp(200, {"ok": 1})])
    s = _Session(lambda *a: next(seq))
    r = ds._request(s, "GET", "https://x.example/", what="X")
    assert r.json() == {"ok": 1} and len(s.calls) == 3
    assert no_sleep == [3.0, 6.0]
    assert s.calls[0][2]["timeout"] == ds.TIMEOUT and "User-Agent" in s.calls[0][2]["headers"]


def test_request_4xx_fails_immediately(no_sleep):
    s = _Session(lambda *a: _Resp(403))
    with pytest.raises(ds.DepositsSourceError, match="HTTP 403"):
        ds._request(s, "GET", "https://x.example/", what="X")
    assert len(s.calls) == 1 and no_sleep == []


def test_request_network_down(no_sleep):
    s = _Session(lambda *a: requests.exceptions.ConnectionError("нет сети"))
    with pytest.raises(ds.DepositsSourceError, match="3 попыток"):
        ds._request(s, "GET", "https://x.example/", what="X")
    assert len(s.calls) == 3


def test_request_tls_error_not_retried(no_sleep):
    s = _Session(lambda *a: requests.exceptions.SSLError("bad cert"))
    with pytest.raises(ds.DepositsSourceError, match="TLS"):
        ds._request(s, "GET", "https://x.example/", what="X")
    assert len(s.calls) == 1


def test_fetch_sravni_endpoint(no_sleep):
    body = _fx("sravni_list.json")
    s = _Session(lambda m, url, kw: _Resp(200, body) if m == "POST" else _Resp(500))
    items = ds.fetch_sravni(s)
    assert len(s.calls) == len(ds.SRAVNI_PERIODS) <= 20
    assert len(items) == 5 * len(ds.SRAVNI_PERIODS)
    first = s.calls[0][2]["json"]
    assert first["locationV2"] == ds.SRAVNI_MOSCOW and first["currency"] == "rub" and first["depositTypes"] == ["deposit"]
    assert first["periodCodes"] == [] and s.calls[1][2]["json"]["periodCodes"] == ["oneMonth"]


def test_fetch_sravni_falls_back_to_page(no_sleep):
    page = _fx("sravni_page.html")
    s = _Session(lambda m, url, kw: _Resp(200, text=page) if m == "GET" else _Resp(404))
    items = ds.fetch_sravni(s)
    assert len(items) == 3 and s.calls[-1][1] == ds.SRAVNI_PAGE


def test_fetch_sravni_all_down(no_sleep):
    s = _Session(lambda m, url, kw: _Resp(404))
    with pytest.raises(ds.DepositsSourceError):
        ds.fetch_sravni(s)


def test_fetch_banki_single_page(no_sleep):
    body = _fx("banki_list.json")
    s = _Session(lambda m, url, kw: _Resp(200, body))
    rows = ds.fetch_banki(s)
    assert len(rows) == 4 and len(s.calls) == 1
    assert s.calls[0][1] == ds.BANKI_API and s.calls[0][2]["params"]["currency"] == "RUB"


def test_fetch_banki_paginates_until_total(no_sleep):
    body = _fx("banki_list.json")
    pages = []

    def h(m, url, kw):
        pages.append(kw["params"]["page"])
        return _Resp(200, {**body, "total": 250})
    s = _Session(h)
    rows = ds.fetch_banki(s)
    assert pages == [1, 2, 3] and len(rows) == 12


def test_fetch_banki_not_json(no_sleep):
    s = _Session(lambda *a: _Resp(200, None, text="<html>captcha</html>"))
    with pytest.raises(ds.DepositsSourceError, match="не JSON"):
        ds.fetch_banki(s)


def test_fetch_finuslugi_page_failure_is_not_source_failure(no_sleep):
    body = _fx("finuslugi_active.json")
    s = _Session(lambda m, url, kw: _Resp(200, body) if url == ds.FINUSLUGI_ACTIVE else _Resp(404))
    products, banks = ds.fetch_finuslugi(s)
    assert len(products) == 7 and banks == []


def test_fetch_finuslugi_ok(no_sleep):
    body, page = _fx("finuslugi_active.json"), _fx("finuslugi_page.html")
    s = _Session(lambda m, url, kw: _Resp(200, body) if url == ds.FINUSLUGI_ACTIVE else _Resp(200, text=page))
    products, banks = ds.fetch_finuslugi(s)
    assert len(products) == 7 and len(banks) == 5


# ================================================================ сборщик (шаг deposits)
def _fixture_records():
    return {
        "sravni": dep.normalize_sravni(ds.sravni_items(_fx("sravni_list.json"))),
        "banki": dep.normalize_banki(ds.banki_rows(_fx("banki_list.json"))),
        "finuslugi": dep.normalize_finuslugi(ds.finuslugi_products(_fx("finuslugi_active.json")),
                                             ds.finuslugi_banks_from_html(_fx("finuslugi_page.html"))),
    }


@pytest.fixture
def collector(tmp_path, monkeypatch):
    """OUT -> tmp; сессия и сеть подменены; min_rows снижены под фикстуры. Возвращает (state, run)."""
    monkeypatch.setattr(cd, "OUT", tmp_path)
    monkeypatch.setattr(cd, "DEPOSITS_WEB_DIR", tmp_path / "web")      # логотипы — не в репозиторий
    monkeypatch.setattr(cd, "_deposits_session", lambda: "fake-session")
    spec = {**cd.SOURCES["deposits"], "min_rows": {"sravni": 1, "banki": 1, "finuslugi": 1, "total": 1}}
    monkeypatch.setattr(cd, "SOURCES", {**cd.SOURCES, "deposits": spec})
    state = {"records": _fixture_records(), "fail": set(), "calls": []}

    def fetch(source, session):
        state["calls"].append((source, session))
        if source in state["fail"]:
            raise ds.DepositsSourceError(f"{source}: HTTP 503")
        return [dict(r) for r in state["records"][source]]
    monkeypatch.setattr(cd, "_deposits_fetch", fetch)

    def run():
        code = cd.main(["--only", "deposits"])
        path = tmp_path / "deposits.json"
        data = dep.unpack_deposits(json.loads(path.read_text(encoding="utf-8"))) if path.exists() else None
        status = json.loads((tmp_path / "status.json").read_text(encoding="utf-8"))
        return code, data, status
    return state, run, tmp_path


def test_collector_all_ok(collector):
    state, run, path = collector
    code, d, status = run()
    assert code == 0
    assert [c[0] for c in state["calls"]] == ["sravni", "banki", "finuslugi"]
    assert all(c[1] == "fake-session" for c in state["calls"])
    assert set(d) == {"updated", "region", "sources", "data"} and d["region"] == "Москва"
    assert all(s["ok"] and s["error"] is None and s["updated"] for s in d["sources"])
    _check_rows(d["data"], web_dir=path / "web")
    raw = json.loads((path / "deposits.json").read_text(encoding="utf-8"))
    assert raw["format"] == dep.PACK_FORMAT and "data" not in raw     # на диске — компактный формат
    for s in d["sources"]:
        assert s["count"] == sum(any(x["id"] == s["id"] for x in r["sources"]) for r in d["data"]) > 0
    assert status["deposits"]["ok"] is True and status["deposits"]["failed"] == []
    assert status["deposits"]["rows"] == len(d["data"])


def test_collector_updated_kept_when_data_unchanged(collector):
    _, run, path = collector
    _, d1, _ = run()
    prev = json.loads((path / "deposits.json").read_text())
    prev["updated"] = "2026-01-01T00:00:00+00:00"
    (path / "deposits.json").write_text(json.dumps(prev, ensure_ascii=False))
    _, d2, _ = run()
    assert d2["updated"] == "2026-01-01T00:00:00+00:00" and d2["data"] == d1["data"]


def test_collector_one_source_down_uses_previous_records(collector):
    state, run, path = collector
    _, d1, _ = run()
    old_upd = _iso_days_ago(1)          # моложе DEPOSITS_STALE_DAYS — записи переносятся
    prev = json.loads((path / "deposits.json").read_text())
    for s in prev["sources"]:
        s["updated"] = old_upd
    (path / "deposits.json").write_text(json.dumps(prev, ensure_ascii=False))

    state["fail"] = {"finuslugi"}
    code, d2, status = run()
    assert code == 0
    src = {s["id"]: s for s in d2["sources"]}
    assert src["finuslugi"]["ok"] is False and "503" in src["finuslugi"]["error"]
    assert src["finuslugi"]["updated"] == old_upd                       # прежняя дата источника
    assert src["sravni"]["ok"] and src["sravni"]["updated"] != old_upd
    fu_before = sorted(r["id"] for r in d1["data"] if any(s["id"] == "finuslugi" for s in r["sources"]))
    fu_after = sorted(r["id"] for r in d2["data"] if any(s["id"] == "finuslugi" for s in r["sources"]))
    assert fu_after == fu_before and src["finuslugi"]["count"] == len(fu_before) > 0
    assert d2["data"] == d1["data"]                                     # данные те же
    assert status["deposits"]["ok"] is True and status["deposits"]["failed"] == ["finuslugi"]
    _check_rows(d2["data"])


@pytest.mark.parametrize("down", ["sravni", "banki", "finuslugi"])
def test_collector_previous_records_reproduce_same_rows(collector, down):
    """Источник упал, остальные вернули то же самое -> витрина не меняется (ставки, расхождения, поля).
    Набор включает вклад, где Сравни считал капитализацию (ставка Сравни — эффективная, rate=None),
    а Банки.ру — нет (capitalization «none»): так выглядят строки kb-solidarnost-…-370 в public/data."""
    state, run, path = collector
    state["records"]["sravni"].append(_rec("sravni", "КБ Солидарность", name="Оптимальный", term=370, rate=None,
                                           src_rate=0.1269, capitalization=None, inn="6316028910"))
    state["records"]["banki"].append(_rec("banki", "КБ Солидарность", name="Оптимальный", term=370, rate=0.121,
                                          capitalization="none", payout="monthly", license="554"))
    _, d1, _ = run()
    row = next(r for r in d1["data"] if r["bank"] == "КБ Солидарность")
    assert row["rate"] == 0.121 and row["rate_mismatch"] is False
    state["fail"] = {down}
    _, d2, _ = run()
    before = {r["id"]: r for r in d1["data"]}
    after = {r["id"]: r for r in d2["data"]}
    assert set(after) == set(before)
    diff = {k: (before[k]["rate"], after[k]["rate"], after[k]["rate_mismatch"]) for k in before
            if (before[k]["rate"], before[k]["rate_mismatch"]) != (after[k]["rate"], after[k]["rate_mismatch"])}
    assert not diff, f"после сбоя {down} изменились ставки/расхождения: {diff}"


def test_collector_all_sources_down_keeps_file(collector):
    state, run, path = collector
    run()
    before = (path / "deposits.json").read_bytes()
    state["fail"] = {"sravni", "banki", "finuslugi"}
    code, _, status = run()
    assert code == 1
    assert (path / "deposits.json").read_bytes() == before
    assert status["deposits"]["ok"] is False and "ни один агрегатор" in status["deposits"]["error"]
    assert not list(path.glob(".*.tmp"))


def test_collector_all_down_without_previous_file(collector):
    state, run, path = collector
    state["fail"] = {"sravni", "banki", "finuslugi"}
    code, d, _ = run()
    assert code == 1 and d is None


def test_collector_too_few_rows_is_source_failure(collector, monkeypatch):
    state, run, path = collector
    spec = {**cd.SOURCES["deposits"], "min_rows": {"sravni": 1, "banki": 1000, "finuslugi": 1, "total": 1}}
    monkeypatch.setattr(cd, "SOURCES", {**cd.SOURCES, "deposits": spec})
    code, d, status = run()
    assert code == 0
    src = {s["id"]: s for s in d["sources"]}
    assert src["banki"]["ok"] is False and "слишком мало" in src["banki"]["error"]
    assert src["banki"]["count"] == 0          # прошлого файла нет — записей Банки.ру нет
    assert status["deposits"]["failed"] == ["banki"]


def test_collector_deposits_not_in_default_run():
    assert cd.SOURCES["deposits"]["default"] is False


def test_deposits_fetch_unknown_source():
    with pytest.raises(ValueError):
        cd._deposits_fetch("nope", None)


# ================================================================ второй круг: капитализация и rate_kind
def test_merge_capitalization_priority_sravni_rate_becomes_effective():
    """Сравни без капитализации 12 % + Банки.ру ежемесячно 10 %: капитализация — от Банки.ру, ставка Сравни
    при ней эффективная (rate_kind effective) и в rate/rate_mismatch не входит."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.12, capitalization="none"),
        _rec("banki", "Банк А", rate=0.10, capitalization="monthly"),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["rate"], r["capitalization"], r["rate_mismatch"]) == (0.10, "monthly", False)
    by = {s["id"]: s for s in r["sources"]}
    assert by["sravni"] == {"id": "sravni", "url": "https://sravni.example/bank-a/start", "rate": 0.12, "rate_kind": "effective"}
    assert "rate_kind" not in by["banki"]


def test_merge_same_capitalization_sravni_stays_nominal():
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.12, capitalization="none"),
        _rec("banki", "Банк А", rate=0.10, capitalization="none"),
    ])
    r = rows[0]
    assert r["rate"] == 0.10 and r["rate_mismatch"] is True     # ставка Банки.ру; Сравни расходится
    assert all("rate_kind" not in s and "capitalization" not in s for s in r["sources"])


def test_merge_capitalization_priority_banki_quarterly_over_sravni():
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.15, capitalization="none"),
        _rec("banki", "Банк А", rate=0.13, capitalization="quarterly", rate_min=0.11),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["rate"], r["rate_min"], r["capitalization"], r["rate_mismatch"]) == (0.13, 0.11, "quarterly", False)
    assert {s["id"]: s.get("rate_kind") for s in r["sources"]} == {"sravni": "effective", "banki": None}


def test_merge_finuslugi_other_capitalization_separate_from_sravni():
    """Сравни без капитализации 15 % (прямая строка) + Финуслуги ежеквартально 13 %: капитализация разная —
    Финуслуги отдельной строкой via finuslugi, в прямой строке их нет."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.15, capitalization="none"),
        _rec("finuslugi", "Банк А", rate=0.13, capitalization="quarterly", rate_min=0.11),
    ])
    by = {r["id"]: r for r in rows}
    assert set(by) == {"bank-a-start-91", "bank-a-start-91-finuslugi"}
    d, f = by["bank-a-start-91"], by["bank-a-start-91-finuslugi"]
    assert (d["rate"], d["capitalization"], d["via"], d["rate_mismatch"]) == (0.15, "none", None, False)
    assert [s["id"] for s in d["sources"]] == ["sravni"]
    assert (f["rate"], f["rate_min"], f["capitalization"], f["via"]) == (0.13, 0.11, "quarterly", "finuslugi")
    assert [s["id"] for s in f["sources"]] == ["finuslugi"]


def test_merge_rate_min_only_from_matching_capitalization():
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", rate=0.10, capitalization="monthly", rate_min=0.09),
        _rec("sravni", "Банк А", rate=0.12, capitalization="none", rate_min=0.01),
    ])
    assert rows[0]["rate_min"] == 0.09


def test_merge_capitalization_conflict_between_nominal_sources():
    """Банки.ру «ежемесячно» 10 % и Финуслуги «без капитализации» 20 %: две строки — прямая (Банки.ру) и
    via finuslugi; поле sources[].capitalization больше не возникает."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", rate=0.10, capitalization="monthly"),
        _rec("finuslugi", "Банк А", rate=0.20, capitalization="none", rate_min=0.05, amount_min=1),
    ])
    by = {r["id"]: r for r in rows}
    d, f = by["bank-a-start-91"], by["bank-a-start-91-finuslugi"]
    assert (d["capitalization"], d["rate"], d["rate_min"], d["rate_mismatch"], d["via"]) == ("monthly", 0.10, None, False, None)
    assert [s["id"] for s in d["sources"]] == ["banki"]
    assert (f["capitalization"], f["rate"], f["rate_min"], f["amount_min"], f["via"]) == ("none", 0.20, 0.05, 1, "finuslugi")
    assert all("capitalization" not in s for r in rows for s in r["sources"])


def test_merge_same_source_two_capitalizations_no_capitalization_mark():
    """Две записи Банки.ру на один срок с разной капитализацией: строка одна (капитализация первой номинальной),
    в sources[] — запись с выбранной капитализацией, без поля capitalization; одна площадка — не расхождение."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", rate=0.10, capitalization="monthly"),
        _rec("banki", "Банк А", rate=0.12, capitalization="none"),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["capitalization"], r["rate"], r["rate_mismatch"]) == ("monthly", 0.10, False)
    assert r["sources"] == [{"id": "banki", "url": "https://banki.example/bank-a/start", "rate": 0.10}]


def test_merge_capitalization_conflict_close_rates_no_mismatch():
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", rate=0.10, capitalization="monthly"),
        _rec("finuslugi", "Банк А", rate=0.1005, capitalization="none"),
    ])
    assert rows[0]["rate"] == 0.10 and rows[0]["rate_mismatch"] is False


# ================================================================ второй круг: соседние сроки
def test_term_tolerance_constant():
    assert dep.TERM_TOLERANCE == 3


@pytest.mark.parametrize("t2,rows_n", [(181, 1), (182, 1), (184, 1), (185, 2), (178, 1), (177, 2)])
def test_merge_neighbor_terms_tolerance(t2, rows_n):
    """Банки.ру 181 + Сравни на соседнем сроке: в пределах 3 дней — одна строка, срок — от Банки.ру (приоритет)."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", term=181, rate=0.15),
        _rec("sravni", "Банк А", term=t2, rate=0.15),
    ])
    assert len(rows) == rows_n
    if rows_n == 1:
        assert rows[0]["term_days"] == 181
        assert [s["id"] for s in rows[0]["sources"]] == ["sravni", "banki"]


@pytest.mark.parametrize("t2,rows_n", [(181, 1), (182, 1), (184, 1), (185, 2), (178, 1), (177, 2)])
def test_merge_neighbor_terms_finuslugi_attached_to_direct(t2, rows_n):
    """Финуслуги 181 + Сравни на соседнем сроке, ставки равны: Финуслуги прикрепляются к кластеру Сравни, срок
    строки — от прямого источника (Сравни); дальше 3 дней — своя строка (единственный источник, без суффикса)."""
    rows = dep.merge_deposits([
        _rec("finuslugi", "Банк А", term=181, rate=0.15),
        _rec("sravni", "Банк А", term=t2, rate=0.15),
    ])
    assert len(rows) == rows_n
    if rows_n == 1:
        assert rows[0]["term_days"] == t2 and rows[0]["via"] is None
        assert [s["id"] for s in rows[0]["sources"]] == ["sravni", "finuslugi"]
    else:
        assert {(r["term_days"], r["via"]) for r in rows} == {(t2, None), (181, "finuslugi")}
        assert not any(r["id"].endswith("-finuslugi") for r in rows)


def test_merge_neighbor_terms_term_from_priority_source():
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", term=181, rate=0.15),
        _rec("finuslugi", "Банк А", term=183, rate=0.15),
        _rec("banki", "Банк А", term=182, rate=0.15),
    ])
    assert len(rows) == 1 and rows[0]["term_days"] == 182        # Банки.ру — первый по приоритету
    assert rows[0]["id"] == "bank-a-start-182"
    assert len(rows[0]["sources"]) == 3


def test_merge_banki_term_range():
    """Строка сетки Банки.ру «120d–134d» (БыстроБанк, banki_list.json): срок 130 у Финуслуг — тот же вклад,
    хоть и дальше TERM_TOLERANCE от 120; срок 140 — уже нет."""
    banki = [r for r in dep.normalize_banki(ds.banki_rows(_fx("banki_list.json"))) if r["bank"] == "БыстроБанк"]
    first = next(r for r in banki if r["term_days"] == 120)
    assert first["_term_to"] == 134
    fu = [_rec("finuslugi", "БыстроБанк", name="Отличный старт", term=t, rate=0.142, license="1745") for t in (130, 140)]
    rows = dep.merge_deposits(banki + fu)
    by_term = {r["term_days"]: r for r in rows}
    assert [s["id"] for s in by_term[120]["sources"]] == ["banki", "finuslugi"]
    assert 130 not in by_term
    assert [s["id"] for s in by_term[140]["sources"]] == ["finuslugi"]
    assert set(by_term) == {120, 140, 181, 366}


def test_merge_same_source_neighbor_terms_not_glued():
    """ЗЕНИТ у Банки.ру: 91 и 92 дня — два разных предложения одного источника, две строки; Сравни 91 —
    к строке 91."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк ЗЕНИТ", name="Праздничный", term=91, rate=0.15),
        _rec("banki", "Банк ЗЕНИТ", name="Праздничный", term=92, rate=0.16),
        _rec("sravni", "ЗЕНИТ", name="Праздничный", term=91, rate=0.15),
    ])
    assert [(r["term_days"], r["rate"], [s["id"] for s in r["sources"]]) for r in rows] == [
        (91, 0.15, ["sravni", "banki"]), (92, 0.16, ["banki"])]
    assert len({r["id"] for r in rows}) == 2


def test_merge_term_clusters_do_not_chain():
    """Допуск считается от начала группы: 91, 94, 97 одного вклада от разных источников не склеиваются в одну
    строку цепочкой (97 − 91 > 3)."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", term=91), _rec("finuslugi", "Банк А", term=94), _rec("sravni", "Банк А", term=97),
    ])
    assert [r["term_days"] for r in rows] == [91, 97]


# ================================================================ второй круг: бюджет времени источника
class _Clock:
    def __init__(self, t=0.0):
        self.t = t

    def __call__(self):
        return self.t


@pytest.fixture
def clock(monkeypatch):
    c = _Clock(1000.0)
    monkeypatch.setattr(ds, "_clock", c)
    return c


def test_source_budget_constant():
    assert ds.SOURCE_BUDGET > 0


def test_request_no_attempt_after_deadline(no_sleep, clock):
    s = _Session(lambda *a: _Resp(200, {}))
    with pytest.raises(ds.DepositsSourceError, match="бюджет"):
        ds._request(s, "GET", "https://x.example/", what="X", deadline=clock.t - 1)
    assert s.calls == []


def test_request_stops_retrying_when_deadline_passes(no_sleep, clock):
    def h(*a):
        clock.t += 50          # каждый запрос «длится» 50 с
        return _Resp(503)
    s = _Session(h)
    with pytest.raises(ds.DepositsSourceError, match="бюджет.*HTTP 503"):
        ds._request(s, "GET", "https://x.example/", what="X", retries=5, deadline=clock.t + 60)
    assert len(s.calls) == 2       # 1000 -> 1050 (осталось 10 с, вторая попытка) -> 1100 (бюджет исчерпан)


def test_request_timeout_capped_by_deadline(no_sleep, clock):
    s = _Session(lambda *a: _Resp(200, {}))
    ds._request(s, "GET", "https://x.example/", what="X", deadline=clock.t + 7.5)
    assert s.calls[0][2]["timeout"] == 7.5
    ds._request(s, "GET", "https://x.example/", what="X", deadline=clock.t + 1000)
    assert s.calls[1][2]["timeout"] == ds.TIMEOUT
    ds._request(s, "GET", "https://x.example/", what="X")
    assert s.calls[2][2]["timeout"] == ds.TIMEOUT


def test_fetch_sravni_budget_exhausted(no_sleep, clock):
    body = _fx("sravni_list.json")

    def h(m, url, kw):
        clock.t += ds.SOURCE_BUDGET          # первый срок съел весь бюджет
        return _Resp(200, body)
    s = _Session(h)
    with pytest.raises(ds.DepositsSourceError, match="бюджет"):
        ds.fetch_sravni(s)
    assert len(s.calls) == 1


def test_fetch_sravni_fails_midway_partial_is_error(no_sleep, clock):
    """Первый срок получен, второй упал: неполный набор не публикуется — DepositsSourceError, без запасной страницы."""
    body = _fx("sravni_list.json")
    n = {"post": 0}

    def h(m, url, kw):
        if m == "GET":
            return _Resp(200, text=_fx("sravni_page.html"))
        n["post"] += 1
        return _Resp(200, body) if n["post"] == 1 else _Resp(404)
    s = _Session(h)
    with pytest.raises(ds.DepositsSourceError, match="част"):
        ds.fetch_sravni(s)
    assert all(c[0] == "POST" for c in s.calls) and len(s.calls) == 2


def test_fetch_sravni_nothing_received_uses_page(no_sleep, clock):
    s = _Session(lambda m, url, kw: _Resp(200, text=_fx("sravni_page.html")) if m == "GET" else _Resp(403))
    items = ds.fetch_sravni(s)
    assert len(items) == 3
    assert [c[0] for c in s.calls] == ["POST", "GET"]       # после первого сбоя цикл сроков прерван


# ================================================================ второй круг: устаревшие записи упавшего источника
def test_deposits_fresh():
    now = dt.datetime(2026, 11, 30, 12, tzinfo=dt.timezone.utc)
    assert cd.DEPOSITS_STALE_DAYS == 14
    assert cd._deposits_fresh("2026-11-29T12:00:00+00:00", now) is True
    assert cd._deposits_fresh("2026-11-16T12:00:00+00:00", now) is True          # ровно 14 дней
    assert cd._deposits_fresh("2026-11-16T11:59:59+00:00", now) is False
    assert cd._deposits_fresh("2026-11-30T15:00:00+03:00", now) is True
    assert cd._deposits_fresh("2026-11-20T00:00:00Z", now) is True
    assert cd._deposits_fresh("2026-11-20T00:00:00", now) is True               # без пояса — UTC
    for bad in (None, "", "вчера", 12345):
        assert cd._deposits_fresh(bad, now) is False


def _age_sources(path, days):
    prev = json.loads((path / "deposits.json").read_text())
    upd = _iso_days_ago(days)
    for s in prev["sources"]:
        s["updated"] = upd
    (path / "deposits.json").write_text(json.dumps(prev, ensure_ascii=False))
    return prev, upd


def test_collector_stale_previous_records_dropped(collector):
    state, run, path = collector
    _, d1, _ = run()
    _, old = _age_sources(path, 20)
    state["fail"] = {"finuslugi"}
    code, d2, status = run()
    assert code == 0
    src = {s["id"]: s for s in d2["sources"]}
    assert src["finuslugi"]["ok"] is False and src["finuslugi"]["updated"] == old and "503" in src["finuslugi"]["error"]
    assert src["finuslugi"]["count"] == 0
    assert not any(s["id"] == "finuslugi" for r in d2["data"] for s in r["sources"])
    assert status["deposits"]["failed"] == ["finuslugi"]
    assert len(d2["data"]) < len(d1["data"])


def test_collector_fresh_previous_records_kept(collector):
    state, run, path = collector
    _, d1, _ = run()
    _, upd = _age_sources(path, 13)
    state["fail"] = {"finuslugi"}
    _, d2, _ = run()
    src = {s["id"]: s for s in d2["sources"]}
    assert src["finuslugi"]["ok"] is False and src["finuslugi"]["updated"] == upd
    assert src["finuslugi"]["count"] > 0 and d2["data"] == d1["data"]


def test_collector_no_previous_updated_drops_records(collector):
    state, run, path = collector
    run()
    prev = json.loads((path / "deposits.json").read_text())
    for s in prev["sources"]:
        s["updated"] = None
    (path / "deposits.json").write_text(json.dumps(prev, ensure_ascii=False))
    state["fail"] = {"banki"}
    _, d2, _ = run()
    src = {s["id"]: s for s in d2["sources"]}
    assert src["banki"]["ok"] is False and src["banki"]["count"] == 0 and src["banki"]["updated"] is None


def test_collector_previous_records_cap_conflict_banki_finuslugi(collector):
    """Финуслуги упали, остальные вернули то же — витрина не должна меняться. Вклад, где Банки.ру даёт
    «ежемесячно» 10 %, а Финуслуги — «без капитализации» 20 %: до сбоя rate 10 % (капитализация Банки.ру);
    после сбоя запись Финуслуг восстанавливается из прошлого файла с капитализацией строки (monthly) — и её
    20 % попадает в rate."""
    state, run, path = collector
    state["records"]["banki"].append(_rec("banki", "Тест-Банк", name="Конфликт", term=181, rate=0.10,
                                          capitalization="monthly", license="9999"))
    state["records"]["finuslugi"].append(_rec("finuslugi", "Тест-Банк", name="Конфликт", term=181, rate=0.20,
                                              capitalization="none", license="9999"))
    _, d1, _ = run()
    before = next(r for r in d1["data"] if r["bank"] == "Тест-Банк")
    assert before["rate"] == 0.10
    state["fail"] = {"finuslugi"}
    _, d2, _ = run()
    after = next(r for r in d2["data"] if r["bank"] == "Тест-Банк")
    assert (after["rate"], after["rate_mismatch"]) == (before["rate"], before["rate_mismatch"])


# ================================================================ второй круг: коды и ссылки
@pytest.mark.parametrize("text,code", [
    ("раз в 3 месяца", "quarterly"), ("каждые 3 месяца", "quarterly"), ("Раз в 3-х месяцев", "quarterly"),
    ("раз в 6 месяцев", "semiannual"), ("каждые 6 месяцев", "semiannual"), ("раз в 12 месяцев", "annual"),
    ("раз в 1 месяц", "monthly"), ("раз в полгода", "semiannual"), ("раз в 5 месяцев", None),
])
def test_period_code_numeric_months(text, code):
    assert dep.period_code(text) == code


def test_payout_code_semiannual():
    assert dep.payout_code("раз в полгода") == "semiannual"
    assert dep.payout_code("раз в 6 месяцев") == "semiannual"
    assert dep.payout_code("раз в 3 месяца") == "quarterly"
    assert "semiannual" in dep.PAYOUTS


def test_normalize_banki_semiannual_payout():
    recs = dep.normalize_banki([_banki_row(payment_period_list={"7": "раз в полгода"})])
    assert recs[0]["payout"] == "semiannual" and recs[0]["capitalization"] == "none"


def test_normalize_banki_early_close():
    pref = dep.normalize_banki([_banki_row(early_termination_method={"id": 2, "name": "льготное"})])[0]
    assert pref["early_close"] is None and "Льготное досрочное расторжение" in pref["conditions"]
    dem = dep.normalize_banki([_banki_row(early_termination_method={"id": 1, "name": "до востребования"})])[0]
    assert dem["early_close"] == "reduced"
    assert dep.normalize_banki([_banki_row()])[0]["early_close"] is None
    # фикстура: БЖФ «Классический с пролонгацией» — льготное расторжение
    bzhf = [r for r in dep.normalize_banki(ds.banki_rows(_fx("banki_list.json"))) if r["bank"] == "Банк Жилищного Финансирования"]
    assert bzhf and all(r["early_close"] is None for r in bzhf)


@pytest.mark.parametrize("pu,ok", [
    ("/products/deposits/deposit/24384/", True),
    ("//evil.example/x", False), ("@evil.example/x", False), ("https://evil.example/x", False),
    ("javascript:alert(1)", False), (None, False), (123, False),
])
def test_normalize_banki_product_url(pu, ok):
    url = dep.normalize_banki([_banki_row(product_url=pu)])[0]["sources"][0]["url"]
    if ok:
        assert url == "https://www.banki.ru" + pu
    else:
        assert url == dep.SOURCE_META["banki"]["url"]
    assert url.startswith("https://www.banki.ru/")


@pytest.mark.parametrize("logo,expected", [
    ("https://cdn.example/logo.svg", "https://cdn.example/logo.svg"),
    ("http://cdn.example/logo.svg", None), ("//cdn.example/logo.svg", None),
    ("/logo.svg", None), ("javascript:x", None), ("", None), (None, None),
])
def test_bank_logo_https_only(logo, expected):
    rec = dep.normalize_banki([_banki_row(bank_logo=logo)])[0]
    assert rec["_logo"] == expected
    assert dep.merge_deposits([rec])[0]["bank_logo"] == expected


def test_bank_logo_falls_back_to_https_from_other_source():
    rows = dep.merge_deposits([
        dep.normalize_banki([_banki_row(bank_logo="https://banki.example/l.png")])[0],
        _rec("sravni", "Банк Тест", name="Тестовый", logo="http://sravni.example/l.png"),
    ])
    assert rows[0]["bank_logo"] == "https://banki.example/l.png"



# ================================================================ третий круг: ставка ведущей записи
def test_merge_uralsib_like_lead_rate_and_mismatch():
    """Сравни 20 % (номинальная, без капитализации) + Банки.ру 13,71 % без капитализации: rate — Банки.ру,
    расхождение отмечено (а не «максимум» 20 %)."""
    rows = dep.merge_deposits([
        _rec("sravni", "Уралсиб", name="Прогноз отличный", term=181, rate=0.20, inn="0274062111"),
        _rec("banki", "Банк УРАЛСИБ", name="Прогноз отличный", term=181, rate=0.1371, license="30"),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["rate"], r["rate_mismatch"], r["capitalization"]) == (0.1371, True, "none")
    assert {s["id"]: s["rate"] for s in r["sources"]} == {"sravni": 0.20, "banki": 0.1371}
    assert r["bank"] == "Уралсиб"                                # название банка — приоритет Сравни


def test_merge_finuslugi_and_sravni_without_banki():
    """Сравни 15,5 % + Финуслуги 15 % без Банки.ру: прямая строка — Сравни; Финуслуги отличаются на 0,5 п.п. —
    отдельная строка со своими rate_min и суммами."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.155, amount_min=1),
        _rec("finuslugi", "Банк А", rate=0.15, rate_min=0.14, amount_min=10_000, amount_max=3_000_000),
    ])
    by = {r["id"]: r for r in rows}
    d, f = by["bank-a-start-91"], by["bank-a-start-91-finuslugi"]
    assert (d["rate"], d["amount_min"], d["rate_mismatch"], d["via"]) == (0.155, 1, False, None)
    assert (f["rate"], f["rate_min"], f["amount_min"], f["amount_max"], f["via"]) == (0.15, 0.14, 10_000, 3_000_000, "finuslugi")


def test_merge_finuslugi_and_sravni_close_rates_glued():
    """Сравни 15,05 % + Финуслуги 15 % (≤ 0,1 п.п.): одна строка целиком от Сравни (ставка, суммы, rate_min),
    Финуслуги — только ссылка в sources[]."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.1505, amount_min=1),
        _rec("finuslugi", "Банк А", rate=0.15, rate_min=0.14, amount_min=10_000, amount_max=3_000_000),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["rate"], r["rate_min"], r["amount_min"], r["amount_max"]) == (0.1505, None, 1, None)
    assert (r["rate_mismatch"], r["via"], r["id"]) == (False, None, "bank-a-start-91")
    assert {s["id"]: s["rate"] for s in r["sources"]} == {"sravni": 0.1505, "finuslugi": 0.15}


def test_merge_only_sravni_nominal():
    rows = dep.merge_deposits([_rec("sravni", "Банк А", rate=0.155)])
    assert rows[0]["rate"] == 0.155 and rows[0]["rate_mismatch"] is False


def test_merge_one_platform_grid_rows_not_mismatch():
    """Несколько строк сетки одной площадки (разные суммы) на один срок: rate — большая из них, это не расхождение;
    другая площадка в пределах 0,1 п.п. от rate — тоже нет."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", rate=0.14, rate_min=0.12, amount_min=10_000),
        _rec("banki", "Банк А", rate=0.16, rate_min=0.15, amount_min=1_000_000),
        _rec("sravni", "Банк А", rate=0.1595),
    ])
    r = rows[0]
    assert (r["rate"], r["rate_min"], r["amount_min"], r["rate_mismatch"]) == (0.16, 0.15, 1_000_000, False)
    assert {s["id"]: s["rate"] for s in r["sources"]} == {"sravni": 0.1595, "banki": 0.16}


def test_merge_conditions_from_selected_capitalization_first():
    """Банки.ру (monthly) ведёт, у его записи условия не заполнены — они берутся у остальных (Сравни без
    капитализации: её ставка — эффективная, условия — годятся как запасные)."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.15, capitalization="none", payout="end", replenish=False,
             early_close="rate_kept", online=True),
        _rec("banki", "Банк А", rate=0.14, capitalization="monthly", payout=None, replenish=None,
             early_close=None, online=None),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert r["capitalization"] == "monthly" and r["rate"] == 0.14
    assert r["payout"] == "end" and r["early_close"] == "rate_kept"
    assert (r["replenish"], r["online"]) == (False, True)
    assert {s["id"]: s.get("rate_kind") for s in r["sources"]} == {"sravni": "effective", "banki": None}


def test_merge_glued_finuslugi_do_not_supply_conditions():
    """Финуслуги той же капитализации в пределах 0,1 п.п. склеены, но условия строки — только от прямых источников:
    пустые у Банки.ру берутся у Сравни, а не у Финуслуг."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.15, capitalization="none", replenish=False, online=False),
        _rec("finuslugi", "Банк А", rate=0.1405, capitalization="monthly", replenish=True, online=True,
             conditions=["Промо"], new_clients_only=True),
        _rec("banki", "Банк А", rate=0.14, capitalization="monthly", replenish=None, online=None),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["rate"], r["via"], r["rate_mismatch"]) == (0.14, None, False)
    assert (r["replenish"], r["online"], r["new_clients_only"], r["conditions"]) == (False, False, None, [])
    assert [s["id"] for s in r["sources"]] == ["sravni", "banki", "finuslugi"]


def test_merge_conditions_prefer_compatible_record_over_priority():
    """Финуслуги ведут (у Банки.ру номинальной ставки нет), капитализация monthly — условия из записи
    Финуслуг, а не из записи Банки.ру без ставки (Банки.ру выше по приоритету, но несовместима)."""
    banki = dep._record("banki", bank="Банк А", name="Старт", term_days=91, rate=None, url="https://banki.example/a",
                        capitalization="none", payout="end", replenish=False, online=False)
    rows = dep.merge_deposits([
        banki,
        _rec("finuslugi", "Банк А", rate=0.15, capitalization="monthly", payout=None, replenish=True, online=True),
    ])
    r = rows[0]
    assert r["capitalization"] == "monthly" and r["rate"] == 0.15
    assert (r["replenish"], r["online"]) == (True, True)
    assert r["payout"] == "end"                 # у совместимой записи нет — первое известное у остальных



# ================================================================ Финуслуги: склейка или отдельная строка (via)
def _by_id(rows):
    return {r["id"]: r for r in rows}


@pytest.mark.parametrize("fu_rate", [0.15, 0.1495, 0.1505, 0.149, 0.151])
def test_finuslugi_within_threshold_glued(fu_rate):
    rows = dep.merge_deposits([_rec("banki", "Банк А", rate=0.15), _rec("finuslugi", "Банк А", rate=fu_rate)])
    assert len(rows) == 1
    r = rows[0]
    assert (r["id"], r["via"], r["rate"], r["rate_mismatch"]) == ("bank-a-start-91", None, 0.15, False)
    assert {x["id"]: x["rate"] for x in r["sources"]} == {"banki": 0.15, "finuslugi": fu_rate}


@pytest.mark.parametrize("fu_rate", [0.1489, 0.1511, 0.2, 0.05])
def test_finuslugi_beyond_threshold_separate_row(fu_rate):
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", rate=0.15, amount_min=10_000),
        _rec("finuslugi", "Банк А", rate=fu_rate, amount_min=50_000, rate_min=0.01, conditions=["Промо"]),
    ])
    by = _by_id(rows)
    assert list(by) == ["bank-a-start-91", "bank-a-start-91-finuslugi"]       # прямая строка — первой
    d, f = by["bank-a-start-91"], by["bank-a-start-91-finuslugi"]
    assert (d["via"], d["rate"], d["amount_min"], d["rate_min"], d["rate_mismatch"]) == (None, 0.15, 10_000, None, False)
    assert [x["id"] for x in d["sources"]] == ["banki"] and d["conditions"] == []
    assert (f["via"], f["rate"], f["amount_min"], f["rate_mismatch"]) == ("finuslugi", fu_rate, 50_000, False)
    assert [x["id"] for x in f["sources"]] == ["finuslugi"] and f["conditions"] == ["Промо"]
    assert f["name"] == d["name"] and f["term_days"] == d["term_days"] and f["bank"] == d["bank"]


def test_finuslugi_other_capitalization_same_rate_separate():
    rows = dep.merge_deposits([_rec("banki", "Банк А", rate=0.15, capitalization="none"),
                               _rec("finuslugi", "Банк А", rate=0.15, capitalization="monthly")])
    by = _by_id(rows)
    assert by["bank-a-start-91"]["capitalization"] == "none" and by["bank-a-start-91"]["via"] is None
    assert by["bank-a-start-91-finuslugi"]["capitalization"] == "monthly"
    assert by["bank-a-start-91-finuslugi"]["via"] == "finuslugi"


def test_finuslugi_two_records_one_glued_one_separate():
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", rate=0.15, capitalization="monthly"),
        _rec("finuslugi", "Банк А", rate=0.1501, capitalization="monthly"),
        _rec("finuslugi", "Банк А", rate=0.18, capitalization="none"),
    ])
    by = _by_id(rows)
    assert [x["id"] for x in by["bank-a-start-91"]["sources"]] == ["banki", "finuslugi"]
    f = by["bank-a-start-91-finuslugi"]
    assert (f["rate"], f["capitalization"], f["via"]) == (0.18, "none", "finuslugi")


def test_finuslugi_only_source_via_without_suffix():
    rows = dep.merge_deposits([_rec("finuslugi", "Банк А", rate=0.15)])
    assert [(r["id"], r["via"], r["rate"]) for r in rows] == [("bank-a-start-91", "finuslugi", 0.15)]
    # Финуслуги + Сравни с капитализацией (ставка Сравни эффективная): Финуслуги — единственный номинальный источник
    rows = dep.merge_deposits([_rec("finuslugi", "Банк А", rate=0.15, capitalization="monthly"),
                               _rec("sravni", "Банк А", rate=None, src_rate=0.16, capitalization=None)])
    assert len(rows) == 1
    r = rows[0]
    assert (r["id"], r["via"], r["rate"], r["capitalization"]) == ("bank-a-start-91", "finuslugi", 0.15, "monthly")
    assert {x["id"]: x.get("rate_kind") for x in r["sources"]} == {"sravni": "effective", "finuslugi": None}


def test_finuslugi_separate_row_with_neighbor_term_uses_own_term():
    """Прямая строка Банки.ру 182 дня, Финуслуги 181 день и другая ставка: отдельная строка — со своим сроком
    (контракт: id = slug(банк)-slug(вклад)-срок-finuslugi)."""
    rows = dep.merge_deposits([_rec("banki", "Банк А", term=182, rate=0.15),
                               _rec("finuslugi", "Банк А", term=181, rate=0.2)])
    assert sorted(r["id"] for r in rows) == ["bank-a-start-181-finuslugi", "bank-a-start-182"]


def test_no_finuslugi_via_null():
    rows = dep.merge_deposits([_rec("banki", "Банк А"), _rec("sravni", "Банк Б")])
    assert all(r["via"] is None for r in rows)


def test_fixtures_via_values():
    recs = [r for v in _fixture_records().values() for r in v]
    rows = dep.merge_deposits(recs)
    _check_rows(rows)
    for r in rows:
        ids = {x["id"] for x in r["sources"] if x.get("rate_kind") != "effective"}
        assert r["via"] == ("finuslugi" if ids == {"finuslugi"} else None), (r["id"], ids)


def test_public_via_contract():
    d = _public()
    rows = d["data"]
    by_key: dict = {}
    for r in rows:
        assert r["via"] in (None, "finuslugi"), r["id"]
        by_key.setdefault((r["bank"], dep.name_key(r["name"])), []).append(r)
    for r in rows:
        if r["id"].endswith("-finuslugi"):
            assert r["via"] == "finuslugi", r["id"]
            assert r["id"] == dep.default_id(r["bank"], r["name"], r["term_days"]) + "-finuslugi", r["id"]
            assert [x["id"] for x in r["sources"] if x.get("rate_kind") != "effective"] == ["finuslugi"], r["id"]
            twins = [x for x in by_key[(r["bank"], dep.name_key(r["name"]))]
                     if x["via"] is None and abs(x["term_days"] - r["term_days"]) <= dep.TERM_TOLERANCE]
            assert twins, f"{r['id']}: нет прямой строки того же вклада"
            assert any(x["id"] == r["id"][:-len("-finuslugi")] for x in twins), r["id"]
            assert all("finuslugi" not in {s["id"] for s in x["sources"]} for x in twins), r["id"]
        elif r["via"] == "finuslugi":
            assert {x["id"] for x in r["sources"] if x.get("rate_kind") != "effective"} == {"finuslugi"}, r["id"]
        else:
            fu = [x for x in r["sources"] if x["id"] == "finuslugi"]
            assert all(abs(x["rate"] - r["rate"]) <= dep.MISMATCH + 1e-9 for x in fu), (r["id"], r["rate"], fu)
            assert any(x["id"] != "finuslugi" and x.get("rate_kind") != "effective" for x in r["sources"]), r["id"]
        assert all("capitalization" not in x for x in r["sources"]), r["id"]


def _via_records(state):
    state["records"]["banki"] += [
        _rec("banki", "Банк Виа", name="Далеко", rate=0.15, license="7001"),
        _rec("banki", "Банк Виа", name="Близко", rate=0.15, license="7001"),
        _rec("banki", "Банк Виа", name="Капитал", rate=0.15, capitalization="monthly", license="7001"),
    ]
    state["records"]["finuslugi"] += [
        _rec("finuslugi", "Банк Виа", name="Далеко", rate=0.2, license="7001"),
        _rec("finuslugi", "Банк Виа", name="Близко", rate=0.1505, license="7001"),
        _rec("finuslugi", "Банк Виа", name="Капитал", rate=0.15, capitalization="none", license="7001"),
        _rec("finuslugi", "Банк Виа", name="Только платформа", rate=0.17, license="7001"),
    ]
    state["records"]["sravni"] += [_rec("sravni", "Банк Виа", name="Близко", rate=0.151, inn="7700000701")]


@pytest.mark.parametrize("down", ["finuslugi", "banki", "sravni"])
def test_collector_via_rows_restored_after_outage(collector, down):
    state, run, path = collector
    _via_records(state)
    _, d1, _ = run()
    via = {r["id"]: r["via"] for r in d1["data"] if r["bank"] == "Банк Виа"}
    assert via == {"bank-via-blizko-91": None, "bank-via-daleko-91": None, "bank-via-daleko-91-finuslugi": "finuslugi",
                   "bank-via-kapital-91": None, "bank-via-kapital-91-finuslugi": "finuslugi",
                   "bank-via-tolko-platforma-91": "finuslugi"}, via
    state["fail"] = {down}
    _, d2, _ = run()
    assert d2["data"] == d1["data"], [r["id"] for r in d2["data"] if r not in d1["data"]][:5]


def test_collector_via_rows_all_down_file_unchanged(collector):
    state, run, path = collector
    _via_records(state)
    run()
    before = (path / "deposits.json").read_bytes()
    state["fail"] = {"sravni", "banki", "finuslugi"}
    code, d, _ = run()
    assert code == 1 and (path / "deposits.json").read_bytes() == before
    assert "bank-via-daleko-91-finuslugi" in {r["id"] for r in d["data"]}



# ================================================================ Финуслуги: строка от прямых источников, прикрепление к кластеру
def test_critic_example_1_promo_not_leaking_into_direct_row():
    """Сравни 15,00 % без ограничений + Финуслуги 15,05 % промо на 10–50 тыс.: одна строка 0,15 без сумм,
    без new_clients_only и промо-условий, via null, без расхождения; sources — Сравни и Финуслуги."""
    rows = dep.merge_deposits([
        _rec("sravni", "Банк А", rate=0.15),
        _rec("finuslugi", "Банк А", rate=0.1505, amount_min=10_000, amount_max=50_000, new_clients_only=True,
             conditions=["Промо для новых клиентов Финуслуг"]),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["rate"], r["amount_min"], r["amount_max"], r["new_clients_only"], r["conditions"]) == (0.15, None, None, None, [])
    assert (r["via"], r["rate_mismatch"], r["id"]) == (None, False, "bank-a-start-91")
    assert [s["id"] for s in r["sources"]] == ["sravni", "finuslugi"]


def test_critic_example_2_neighbor_terms_no_duplicate():
    """Банки.ру 181 дн. 14 % + Сравни 183 дн. 14 % + Финуслуги 179 дн. 12 %: прямая строка «…-181» [sravni, banki]
    0,14 и «…-179-finuslugi» 0,12; Финуслуги не разрывают склейку прямых, дублей нет."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", term=181, rate=0.14),
        _rec("sravni", "Банк А", term=183, rate=0.14),
        _rec("finuslugi", "Банк А", term=179, rate=0.12),
    ])
    assert [(r["id"], r["rate"], r["via"], [s["id"] for s in r["sources"]]) for r in rows] == [
        ("bank-a-start-179-finuslugi", 0.12, "finuslugi", ["finuslugi"]),
        ("bank-a-start-181", 0.14, None, ["sravni", "banki"]),
    ]


def test_finuslugi_neighbor_term_close_rate_glued_term_from_direct():
    rows = dep.merge_deposits([_rec("banki", "Банк А", term=181, rate=0.14),
                               _rec("finuslugi", "Банк А", term=183, rate=0.1405)])
    assert [(r["id"], r["term_days"], r["via"]) for r in rows] == [("bank-a-start-181", 181, None)]
    assert {s["id"]: s["rate"] for s in rows[0]["sources"]} == {"banki": 0.14, "finuslugi": 0.1405}


def test_finuslugi_in_banki_term_range_attached():
    """Строка Банки.ру «120–134 дн.»: Финуслуги 130 дн. — в диапазоне, прикрепляются (хоть и дальше 3 дней)."""
    banki = [r for r in dep.normalize_banki(ds.banki_rows(_fx("banki_list.json"))) if r["bank"] == "БыстроБанк"]
    rows = dep.merge_deposits(banki + [_rec("finuslugi", "БыстроБанк", name="Отличный старт", term=130, rate=0.142,
                                            license="1745")])
    r120 = next(r for r in rows if r["term_days"] == 120)
    assert [s["id"] for s in r120["sources"]] == ["banki", "finuslugi"] and r120["via"] is None
    assert not any(r["term_days"] == 130 for r in rows)


def test_two_finuslugi_neighbor_terms_close_rates_one_source_entry():
    """Две записи Финуслуг на соседних сроках с близкими ставками — к одному кластеру; в sources[] одна запись
    Финуслуг (с большей ставкой), строка — от Банки.ру."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", term=181, rate=0.14),
        _rec("finuslugi", "Банк А", term=179, rate=0.1405),
        _rec("finuslugi", "Банк А", term=182, rate=0.1401),
    ])
    assert len(rows) == 1
    r = rows[0]
    assert (r["term_days"], r["rate"], r["via"]) == (181, 0.14, None)
    assert [(s["id"], s["rate"]) for s in r["sources"]] == [("banki", 0.14), ("finuslugi", 0.1405)]


def test_two_finuslugi_neighbor_terms_one_close_one_far():
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", term=181, rate=0.14),
        _rec("finuslugi", "Банк А", term=179, rate=0.1405),
        _rec("finuslugi", "Банк А", term=182, rate=0.12),
    ])
    assert [(r["id"], r["rate"]) for r in rows] == [("bank-a-start-181", 0.14), ("bank-a-start-182-finuslugi", 0.12)]


def test_two_finuslugi_neighbor_terms_both_far_not_lost():
    """Две разные записи Финуслуг (179 дн. 12 % и 182 дн. 11 %) прикрепились к одному кластеру Банки.ру, обе
    далеко по ставке. Это два предложения одного источника на разные сроки (как ЗЕНИТ 91/92 у Банки.ру):
    должны остаться две строки via finuslugi, ни одно не должно пропасть."""
    rows = dep.merge_deposits([
        _rec("banki", "Банк А", term=181, rate=0.14),
        _rec("finuslugi", "Банк А", term=179, rate=0.12),
        _rec("finuslugi", "Банк А", term=182, rate=0.11),
    ])
    fu = {(r["term_days"], r["rate"]) for r in rows if r["via"] == "finuslugi"}
    assert fu == {(179, 0.12), (182, 0.11)}, [(r["id"], r["rate"]) for r in rows]


def test_glued_finuslugi_do_not_affect_mismatch():
    rows = dep.merge_deposits([_rec("banki", "Банк А", rate=0.15), _rec("sravni", "Банк А", rate=0.1505),
                               _rec("finuslugi", "Банк А", rate=0.1509)])
    assert len(rows) == 1 and rows[0]["rate_mismatch"] is False and rows[0]["rate"] == 0.15
    assert len(rows[0]["sources"]) == 3


def test_finuslugi_without_cluster_own_row():
    rows = dep.merge_deposits([_rec("banki", "Банк А", term=91, rate=0.15),
                               _rec("finuslugi", "Банк А", term=181, rate=0.15)])
    assert [(r["id"], r["via"]) for r in rows] == [("bank-a-start-91", None), ("bank-a-start-181", "finuslugi")]
