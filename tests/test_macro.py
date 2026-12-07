"""macro.json (бегущая строка главной) и ret_6m «Популярных» — без сети."""
import json

import pandas as pd
import pytest

from core.config import ROOT
from core.data import cbr, iss
from scripts import collect_data as cd

IDS = ["key_rate", "ruonia", "usd", "eur", "cny", "imoex", "gold", "inflation"]


def _ser(vals, end="2026-11-27"):
    idx = pd.bdate_range(end=end, periods=len(vals))
    return pd.Series(vals, index=idx, dtype=float)


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(cd, "OUT", tmp_path)
    rows = lambda pairs: {"data": [[d, v] for d, v in pairs]}  # noqa: E731
    (tmp_path / "key_rate.json").write_text(json.dumps(rows(
        [("2026-10-23", 0.16), ("2026-10-24", 0.16), ("2026-10-27", 0.15), ("2026-10-28", 0.15), ("2026-11-26", 0.15)])))
    (tmp_path / "ruonia_rate.json").write_text(json.dumps(rows([("2026-11-25", 14.0), ("2026-11-26", 14.5)])))
    (tmp_path / "cbr_gold.json").write_text(json.dumps(rows([("2026-11-26", 100.0), ("2026-11-27", 110.0)])))
    monkeypatch.setattr(cbr, "currency_rate", lambda code, s, e: _ser({"USD": [80, 82], "EUR": [90, 90], "CNY": [12.0, 12.6]}[code]))
    monkeypatch.setattr(iss, "index_history", lambda *a, **k: _ser([2000, 2100]))
    monkeypatch.setattr(cd.dt, "date", type("D", (cd.dt.date,), {"today": staticmethod(lambda: cd.dt.date(2026, 11, 27))}))
    monkeypatch.setattr(cbr, "main_info", lambda: {"inflation": ("2026-10-01", 6.87)})
    monkeypatch.setattr(cd, "SOURCES", {"macro": cd.SOURCES["macro"]})
    return tmp_path


def _items(path):
    return {i["id"]: i for i in json.loads((path / "macro.json").read_text())["items"]}


def test_macro_structure_and_changes(env):
    assert cd.main([]) == 0
    d = json.loads((env / "macro.json").read_text())
    assert set(d) == {"updated", "source", "items"} and [i["id"] for i in d["items"]] == IDS
    for i in d["items"]:
        assert set(i) == {"id", "label", "value", "unit", "prev", "change", "change_kind", "as_of", "source", "stale"}
    it = _items(env)
    assert (it["key_rate"]["value"], it["key_rate"]["prev"], it["key_rate"]["change"]) == (15.0, 16.0, -1.0)
    assert it["key_rate"]["change_kind"] == "pp" and it["ruonia"]["change"] == 0.5
    assert it["usd"]["change"] == 2.5 and it["cny"]["change"] == 5.0 and it["eur"]["change"] == 0.0
    assert it["imoex"]["change"] == 5.0 and it["gold"]["change"] == 10.0 and it["usd"]["change_kind"] == "pct"
    assert it["inflation"]["value"] == 6.87 and it["inflation"]["change"] is None
    assert json.loads((env / "status.json").read_text())["macro"]["ok"] is True


def test_macro_inflation_change_from_previous_file(env, monkeypatch):
    cd.main([])
    monkeypatch.setattr(cbr, "main_info", lambda: {"inflation": ("2026-11-01", 6.5)})
    cd.main([])
    assert _items(env)["inflation"]["change"] == -0.37


def test_macro_source_failure_keeps_previous_item(env, monkeypatch):
    cd.main([])
    def boom(*a, **k):
        raise ConnectionError("down")
    monkeypatch.setattr(iss, "index_history", boom)
    assert cd.main([]) == 0
    assert _items(env)["imoex"]["value"] == 2100.0          # прежняя запись осталась
    assert json.loads((env / "status.json").read_text())["macro"]["stale"] == ["imoex"]


def test_macro_all_fail_keeps_file(env, monkeypatch):
    cd.main([])
    before = (env / "macro.json").read_text()
    def boom(*a, **k):
        raise ConnectionError("down")
    for o, n in ((cbr, "currency_rate"), (iss, "index_history"), (cbr, "main_info")):
        monkeypatch.setattr(o, n, boom)
    for f in ("key_rate", "ruonia_rate", "cbr_gold"):
        (env / f"{f}.json").unlink()
    assert cd.main([]) == 1
    assert (env / "macro.json").read_text() == before
    assert json.loads((env / "status.json").read_text())["macro"]["ok"] is False


def test_macro_is_default_step():
    assert "macro" in [n for n, s in cd.SOURCES.items() if s.get("default", True)]
    assert cd.SOURCES["macro"]["default"] is True


def test_popular_have_finite_ret_6m():
    """Мягкая проверка закоммиченного файла (ночной сбой данных не должен ронять тесты): >= 9 из 11, YDEX обязателен."""
    items = json.loads((ROOT / "public" / "data" / "symbol_stats.json").read_text())["items"]
    ok = lambda sec: isinstance(items.get(sec, {}).get("ret_6m"), float) and abs(items[sec]["ret_6m"]) < 10  # noqa: E731
    popular = "SBER GAZP LKOH YDEX T MOEX ROSN LQDT TMOS EQMX GOLD".split()
    assert sum(map(ok, popular)) >= 9 and ok("YDEX")


def test_ydex_history_spliced_with_yndx(monkeypatch):
    def mc(secid, start, end=None, board="TQBR", legacy_boards=()):
        idx = pd.to_datetime(["2024-05-31", "2024-06-30"] if secid == "YNDX" else ["2024-07-31", "2024-08-31"])
        return pd.Series([1.0, 2.0], index=idx, name=secid)
    monkeypatch.setattr(iss, "monthly_closes", mc)
    s = cd._IssStatsLoader().monthly_closes("YDEX", "2024-01-01", "2024-12-31")
    assert len(s) == 4 and s.name == "YDEX"


def _splice_loader(monkeypatch, old_idx, new_idx):
    def mc(secid, start, end=None, board="TQBR", legacy_boards=()):
        idx = pd.to_datetime(old_idx if secid == "YNDX" else new_idx)
        return pd.Series(range(1, len(idx) + 1), index=idx, dtype=float, name=secid)
    monkeypatch.setattr(iss, "monthly_closes", mc)
    return cd._IssStatsLoader()


def test_splice_cuts_overlap_strictly_and_no_duplicate_months(monkeypatch):
    old = ["2024-04-30", "2024-05-31", "2024-06-30", "2024-07-31", "2024-08-31"]   # пересекается с новым
    s = _splice_loader(monkeypatch, old, ["2024-07-31", "2024-08-31", "2024-09-30"]).monthly_closes("YDEX", "2024-01-01", "2024-12-31")
    assert s.index.is_unique and s.index.is_monotonic_increasing and len(s) == 6
    assert s.loc["2024-07-31"] == 1.0 and s.loc["2024-06-30"] == 3.0     # на 07.2024 — значение нового тикера


def test_splice_gives_ret_6m_and_predecessors_table(monkeypatch):
    from core.analytics.metrics import period_returns
    assert cd.TICKER_PREDECESSORS == {"YDEX": "YNDX"}
    new = pd.date_range("2024-07-31", periods=4, freq="ME")
    old = pd.date_range("2024-01-31", periods=6, freq="ME")
    s = _splice_loader(monkeypatch, old, new).monthly_closes("YDEX", "2024-01-01", "2024-12-31")
    assert period_returns(s)["6M"]["ret"] is not None and s.name == "YDEX"


def test_splice_does_not_merge_dividends():
    # ponytail: дивиденды старого тикера не склеиваются — в symbol_stats берутся только dividends.json[SECID]
    import inspect
    assert "TICKER_PREDECESSORS" not in inspect.getsource(cd.symbol_stats)


MAININFO = """<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>
<MainInfoXMLResponse xmlns="http://web.cbr.ru/"><MainInfoXMLResult><MainInfo xmlns="">
<Inflation Date="01.10.2026">6,87</Inflation><KeyRate Date="23.10.2026">16,5</KeyRate></MainInfo></MainInfoXMLResult></MainInfoXMLResponse>
</soap12:Body></soap12:Envelope>"""


@pytest.mark.parametrize("xml", [MAININFO, MAININFO.replace('<MainInfo xmlns="">', '<MainInfo xmlns="http://web.cbr.ru/">')])
def test_main_info_parses_with_and_without_namespace(monkeypatch, xml):
    monkeypatch.setattr(cbr, "_fetch", lambda *a, **k: xml)
    r = cbr.main_info()
    assert r["inflation"] == ("2026-10-01", 6.87) and r["key_rate"] == ("2026-10-23", 16.5)


def test_main_info_broken_xml_raises(monkeypatch):
    monkeypatch.setattr(cbr, "_fetch", lambda *a, **k: "<a><b>")
    with pytest.raises(Exception):
        cbr.main_info()


def test_macro_stale_flag_and_inflation_not_recomputed(env, monkeypatch):
    cd.main([])
    assert all(i["stale"] is False for i in _items(env).values())    # inflation 2026-10-01: 57 дней < 70
    monkeypatch.setattr(cbr, "main_info", lambda: {"inflation": ("2026-10-01", 7.5)})   # та же дата, другое значение
    cd.main([])
    assert _items(env)["inflation"]["change"] is None
    monkeypatch.setattr(cd.dt, "date", type("D", (cd.dt.date,), {"today": staticmethod(lambda: cd.dt.date(2026, 12, 20))}))
    def boom(*a, **k):
        raise ConnectionError("down")
    monkeypatch.setattr(iss, "index_history", boom)
    cd.main([])
    it = _items(env)
    assert it["imoex"]["stale"] is True and it["inflation"]["stale"] is True and it["gold"]["stale"] is True
    assert cd._macro_item("x", "x", "%", "pct", "s", "2026-01-01", 5.0, 0.0)["change"] is None
    assert cd._macro_item("x", "x", "%", "pp", "s", "2026-01-01", 5.0, 0.0)["change"] == 5.0


def test_bond_quotes_light_file(tmp_path, monkeypatch):
    monkeypatch.setattr(cd, "OUT", tmp_path)
    data = [{"secid": "SU1", "board": "TQOB", "price_pct": 95.5, "yield": 0.14, "maturity_date": "2030-01-01", "name": "x",
             "facevalue": 1000.0},
            {"secid": "SU4", "board": "TQOB", "price_pct": 50.843, "yield": 0.15, "maturity_date": "2041-05-15", "facevalue": 1000.0},
            {"secid": "RU5", "board": "TQOB", "price_pct": 97.0, "yield": 0.08, "maturity_date": "2033-06-01", "facevalue": 10000.0},
            {"secid": "SU6", "board": "TQOB", "price_pct": 90.0, "yield": 0.1, "maturity_date": "2031-01-01"},  # номинала нет
            {"secid": "SU2", "board": "TQOB", "price_pct": 90.0, "yield": None, "maturity_date": "2031-01-01"},
            {"secid": "RU3", "board": "TQCB", "price_pct": 99.0, "yield": 0.2, "maturity_date": "2027-01-01"}]
    cd.write_bond_quotes(data, "2026-11-27T00:00:00Z")
    d = json.loads((tmp_path / "bond_quotes.json").read_text())
    assert set(d) == {"updated", "source", "items"} and d["updated"] == "2026-11-27T00:00:00Z"
    it = d["items"]
    assert it["SU1"] == {"price_pct": 95.5, "price_rub": 955.0, "facevalue": 1000.0, "yield": 0.14, "maturity_date": "2030-01-01"}
    assert it["SU4"]["price_rub"] == 508.43 and it["RU5"]["price_rub"] == 9700.0   # price_pct × номинал / 100
    assert it["SU6"]["price_rub"] is None and it["SU6"]["facevalue"] is None and "SU2" not in it


def test_committed_bond_quotes_consistent():
    q = json.loads((ROOT / "public" / "data" / "bond_quotes.json").read_text())["items"]
    assert 40 <= len(q) and all(set(v) == {"price_pct", "price_rub", "facevalue", "yield", "maturity_date"} for v in q.values())
    assert all(abs(v["price_rub"] - v["price_pct"] * v["facevalue"] / 100) < 0.006 for v in q.values())
    # цена ОФЗ меняется каждый день (файл обновляет сборщик) — проверяем только разумный диапазон цены в % номинала
    assert 20 < q["SU26238RMFS4"]["price_pct"] < 150 and q["SU26238RMFS4"]["facevalue"] == 1000
