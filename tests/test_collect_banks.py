"""Банки: формы 101/102 ЦБ (scripts/collect_banks.py). Без сети: маленькие XML-ответы в духе CreditOrgInfo.asmx."""
from __future__ import annotations

import json

import pytest

from core.analytics.metrics import issuer_metrics
from scripts import collect_banks as cb

ENV = '<?xml version="1.0"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>{}</s:Body></s:Envelope>'
SEARCH = ENV.format("<R xmlns=''><EnumCredits><OrgName>Промсбербанк</OrgName><cregnum>1043</cregnum><OGRN>111</OGRN>"
                    "</EnumCredits><EnumCredits><OrgName>ПАО Сбербанк</OrgName><cregnum>1481</cregnum>"
                    "<OGRN>1027700132195</OGRN></EnumCredits><EnumCredits><cregnum>7</cregnum></EnumCredits></R>")
DATES = ENV.format("<R><dateTime>2026-01-01T00:00:00</dateTime><dateTime>2025-10-01T00:00:00</dateTime></R>")


def f101(rows):
    return ENV.format("<F101FNew xmlns=''>" + "".join(
        f"<F101><pln>{p}</pln><ap>{ap}</ap><numsc>{n}</numsc><vitg>0</vitg><iitg>{v}</iitg></F101>"
        for p, ap, n, v in rows) + "</F101FNew>")


# активы 1000 (тыс.): касса 20.0 100 + кредиты 455 900; обязательства 900: счета 408 880 + 31.1 20 (в т.ч. ITGAP — игнор);
# капитал 100 = 102 (60) + 706 (40, пассив) − ничего; 303 — внутрибанковские, исключаются
ROWS = [("А", "1", "20.0", 100), ("А", "1", "455", 900), ("А", "1", "303", 50), ("А", "1", "ITGAP", 1050),
        ("А", "2", "408", 880), ("А", "2", "31.1", 20), ("А", "2", "102", 60), ("А", "2", "706", 40),
        ("А", "2", "303", 50), ("А", "2", "ITGAP", 1050), ("Б", "1", "801", 5)]
F102 = ENV.format("<F102FNew xmlns=''><F102><symtype>20</symtype><symname>Раздел</symname></F102>"
                  "<F102><symbol>61101</symbol><tp3>40</tp3></F102><F102><symbol>61102</symbol><tp3>0</tp3></F102>"
                  "</F102FNew>")


def test_parse_search_and_pick_regnum():
    c = cb.parse_search(SEARCH)
    assert [x["regnum"] for x in c] == ["1043", "1481", "7"]
    assert cb.pick_regnum(c, "1027700132195") == "1481"
    assert cb.pick_regnum(c, "999") is None        # чужой ОГРН — никакой привязки
    assert cb.pick_regnum(c + c[1:2], "1027700132195") == "1481"   # дубль той же записи не мешает
    assert cb.pick_regnum([{"regnum": "1", "ogrn": "5", "name": ""}, {"regnum": "2", "ogrn": "5", "name": ""}], "5") is None
    assert cb.name_parts('ПАО "Банк "Санкт-Петербург"') == ["Санкт-Петербург"]
    assert cb.parse_dates(DATES) == ["2025-10-01", "2026-01-01"]


def test_balance_and_checks():
    rows = cb.parse_f101(f101(ROWS))
    assert len(rows) == 8                              # ITGAP и план Б отброшены
    b = cb.balance(rows)
    assert b == {"total_assets": 1.0, "total_liabilities": 0.9, "equity_total": 0.1, "profit706": 0.04}
    assert cb.net_income(cb.parse_f102(F102)) == 0.04
    assert cb.check_period(b, 0.04) == []
    assert "баланс не сходится" in cb.check_period(dict(b, equity_total=0.2), 0.04)[0]
    assert "706" in cb.check_period(dict(b, profit706=500.0), 100.0)[0]
    assert cb.net_income({"61102": 5000.0}) == -5.0    # убыток


def test_period_of_and_build_period():
    assert cb.period_of("2026-01-01") == ("2025", "2025-12-31", 12)
    assert cb.period_of("2026-07-01") == ("2026-H1", "2026-06-30", 6)
    assert cb.period_of("2026-04-01") is None and cb.period_of("2024-01-01") is None
    p = cb.build_period("1481", "2026-01-01", f101(ROWS), F102)
    assert p["period"] == "2025" and p["status"] == "ok" and p["report_id"] == "cbr:1481:2026-01-01"
    v = p["values"]
    assert v["total_assets"] == 1.0 and v["equity_parent"] == v["equity_total"] == 0.1
    assert v["net_income_parent_continuing"] == 0.04 and v["debt"] is None and v["cash"] is None
    assert cb.build_period("1481", "2026-01-01", f101([]), F102) is None   # пустая форма


def test_bank_metrics_pe_pb_roe_only():
    v = {k: None for k in cb.VALUE_KEYS} | {"total_assets": 1000.0, "total_liabilities": 900.0, "equity_total": 100.0,
         "equity_parent": 100.0, "net_income_total": 20.0, "net_income_parent": 20.0,
         "net_income_parent_continuing": 20.0, "shares_mln": 10.0}
    m = issuer_metrics(v, 15.0)
    assert m["pe"] == pytest.approx(7.5) and m["pb"] == pytest.approx(1.5) and m["roe"] == pytest.approx(0.2)
    assert m["ev_ebitda"] is None and m["net_debt"] is None and m["fcf"] is None   # капитал 10 % активов — порог 5 % не срабатывает


def test_save_banks_updates_only_bank_keys(tmp_path):
    f = tmp_path / "issuers.json"
    f.write_text(json.dumps({"updated": "x", "issuers": {"1": {"ticker": "AAA"}, "2": {"ticker": "OLD"}}}), encoding="utf-8")
    cb.save_banks({"2": {"ticker": "BANK"}, "3": {"ticker": "NEW"}}, f)
    assert {k: v["ticker"] for k, v in json.loads(f.read_text(encoding="utf-8"))["issuers"].items()} == \
        {"1": "AAA", "3": "NEW", "2": "BANK"}
