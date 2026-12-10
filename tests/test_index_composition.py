"""Состав индексов: расчёты core/analytics/index_composition.py, сборщик и пагинация ISS. Без сети."""
from __future__ import annotations

import json

import pandas as pd
import pytest

from core.analytics import index_composition as calc
from core.data import iss
from core.data.cache import HttpCache
from scripts import collect_index_composition as col


def _days(*d):
    return pd.DatetimeIndex(d)


D = _days("2026-01-12", "2026-01-13", "2026-01-14")
# День 2: A и B по 50 %, A +20 % -> индекс +10 %.
# День 3 (ребалансировка): на начало дня A 20 %, C 80 %; A −10 %, C +5 % -> индекс +2 %.
PRICES = pd.DataFrame({"A": [100, 120, 108], "B": [50, 50, 70], "C": [200, 200, 210]}, index=D, dtype=float)
WEIGHTS = pd.DataFrame({"A": [.5, .6 / 1.1, .18 / 1.02], "B": [.5, .5 / 1.1, None],
                        "C": [None, None, .84 / 1.02]}, index=D, dtype=float)
INDEX = pd.Series([100, 110, 112.2], index=D)


def test_contributions_on_rebalance_day():
    daily = calc.daily_contributions(WEIGHTS, PRICES)
    assert daily.loc[D[2], "A"] == pytest.approx(-.02) and daily.loc[D[2], "C"] == pytest.approx(.04)
    assert pd.isna(daily.loc[D[2], "B"])            # выбывшая в этот день бумага вклада не даёт
    total, other, c = calc.contributions(daily, INDEX, D[0])
    assert total == pytest.approx(.122)
    assert (c["A"], c["B"], c["C"]) == (pytest.approx(.078), pytest.approx(0), pytest.approx(.044))
    assert other == pytest.approx(0, abs=1e-12)


def test_missing_price_goes_to_other():
    total, other, c = calc.contributions(calc.daily_contributions(WEIGHTS, PRICES.drop(columns="C")), INDEX, D[0])
    assert c["C"] == 0 and other == pytest.approx(total - c.sum()) and other > .03


def test_one_asset_and_flat_prices():
    w = pd.DataFrame({"A": [1.0] * 3}, index=D)
    p = pd.DataFrame({"A": [10.0, 10, 10]}, index=D)
    total, other, c = calc.contributions(calc.daily_contributions(w, p), pd.Series(100.0, index=D), D[0])
    assert (total, other, c["A"]) == (0, 0, 0)


def test_period_start_ytd_and_1d():
    d = _days("2025-12-29", "2025-12-30", "2026-01-12", "2026-01-13")      # 31.12 торгов нет
    assert calc.period_start(d, "YTD") == pd.Timestamp("2025-12-30")
    assert calc.period_start(d, "1D") == pd.Timestamp("2026-01-12")
    assert calc.period_start(d[2:], "YTD") is None
    assert calc.period_start(d[:1], "1D") is None
    assert calc.period_start(d, "1Y") is None


def test_price_return_without_price():
    s = pd.Series([100.0, 110.0], index=_days("2026-01-12", "2026-01-30"))
    t = pd.Timestamp
    assert calc.price_return(s, t("2026-01-12"), t("2026-01-30")) == pytest.approx(.1)
    assert calc.price_return(s, t("2026-01-09"), t("2026-01-30")) is None          # на начало цены нет
    assert calc.price_return(s, t("2026-01-12"), t("2026-02-09")) == pytest.approx(.1)   # ровно 10 дней
    assert calc.price_return(s, t("2026-01-12"), t("2026-02-10")) is None          # торги прекратились
    assert calc.price_return(s * float("nan"), t("2026-01-12"), t("2026-01-30")) is None


def test_composition_changes():
    ff = pd.DataFrame({"A": [.5, .5 + 1e-9, .6], "B": [.3] * 3, "C": [.2] * 3}, index=D)
    w = pd.DataFrame({"A": [1, 1, 1], "B": [1, .8, .8], "C": [1, 1, 1]}, index=D, dtype=float)
    out = calc.composition_changes(WEIGHTS, ff, w)
    assert [c["date"] for c in out] == [D[2], D[1]]                      # от новых к старым
    assert out[0]["added"] == [("C", pytest.approx(.84 / 1.02))] and out[0]["removed"] == ["B"]
    assert out[0]["factors"] == [("A", pytest.approx(.5), .6, 1.0, 1.0)]  # изменён ff
    assert out[1] == {"date": D[1], "added": [], "removed": [], "factors": [("B", .3, .3, 1.0, .8)]}   # изменён w
    assert calc.composition_changes(WEIGHTS, ff, w, since=D[2]) == out[:1]
    assert calc.composition_changes(WEIGHTS.iloc[:1]) == [] == calc.composition_changes(WEIGHTS.iloc[:0])


# ---------------------------------------------------------------- сборщик
def test_main_session_prices_before_evening_boundary(monkeypatch):
    d = _days("2026-09-24", "2026-09-25", "2026-09-28")
    calls = []

    def history(s, start, till, *a):
        calls.append(till)
        if s == "NOHIST":
            return pd.DataFrame()
        return pd.DataFrame({"LEGALCLOSEPRICE": [99, None], "CLOSE": [100, 0]}, index=d[:2])

    monkeypatch.setattr(iss, "history", history)
    prices = pd.DataFrame({"A": [200.0, 300, 400], "NOHIST": [1.0, 2, 3]}, index=d)
    out = col.main_session(prices, "2026-09-01")
    assert out["A"].tolist() == pytest.approx([198, 300, 400])      # нет отношения или после 28.09 — свеча
    assert out["NOHIST"].tolist() == [1, 2, 3] and prices["A"].iloc[0] == 200
    assert calls == ["2026-09-27"] * 2
    assert col.main_session(prices, "2026-09-28") is prices and len(calls) == 2


@pytest.mark.parametrize("failure", [iss.ISSError("ISS недоступен"), float("nan")])
def test_failed_collect_keeps_previous_file(monkeypatch, tmp_path, failure):
    """Сбой на последнем обязательном индексе или NaN в результате — прежний файл не затирается."""
    path = tmp_path / "index_composition.json"
    path.write_text("прежний", encoding="utf-8")
    monkeypatch.setattr(col, "DATA", tmp_path)

    def build(code, today):
        last = code == [c for c in col.INDICES if c not in col.OPTIONAL][-1]
        if last and isinstance(failure, Exception):
            raise failure
        return {"as_of": "x", "members": [], "changes": [], "periods": {}, "bad": failure if last else 0}

    monkeypatch.setattr(col, "build", build)
    if isinstance(failure, Exception):
        assert col.main() == 1
    else:
        with pytest.raises(ValueError):
            col.main()
    assert path.read_text(encoding="utf-8") == "прежний"


def test_optional_sector_failure_does_not_abort_collect(monkeypatch, tmp_path):
    """Сбой отраслевого индекса пропускает только его: остальные собраны, файл записан."""
    monkeypatch.setattr(col, "DATA", tmp_path)

    def build(code, today):
        if code in col.OPTIONAL:
            raise iss.ISSError("ISS недоступен")
        return {"as_of": "x", "members": [], "changes": [], "periods": {}}

    monkeypatch.setattr(col, "build", build)
    assert col.main() == 0
    saved = json.loads((tmp_path / "index_composition.json").read_text(encoding="utf-8"))["indices"]
    assert set(saved) == set(col.INDICES) - col.OPTIONAL


def test_successful_collect_replaces_file(monkeypatch, tmp_path):
    monkeypatch.setattr(col, "DATA", tmp_path)
    monkeypatch.setattr(col, "build", lambda c, t: {"as_of": "x", "members": [], "changes": [], "periods": {}})
    assert col.main() == 0
    out = json.loads((tmp_path / "index_composition.json").read_text(encoding="utf-8"))
    assert list(out["indices"]) == list(col.INDICES) and out["aliases"] == col.ALIASES
    assert not list(tmp_path.glob("*.tmp"))


# ---------------------------------------------------------------- пагинация
def test_paged_several_cursor_pages(monkeypatch):
    starts = []

    def get_json(path, params, ttl=None):
        HttpCache.key(path, params)                 # int64 в params ронял ключ кэша
        s = params["start"]
        starts.append(s)
        return {"t": {"columns": ["x"], "data": [[i] for i in range(s, min(s + 2, 5))]},
                "t.cursor": {"columns": ["INDEX", "TOTAL", "PAGESIZE"], "data": [[s, 5, 2]]}}

    monkeypatch.setattr(iss, "get_json", get_json)
    assert iss._paged("/p", {}, "t", None)["x"].tolist() == [0, 1, 2, 3, 4]
    assert starts == [0, 2, 4]
