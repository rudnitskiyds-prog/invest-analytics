"""Дробления, которые биржа не учла в свечах, и ошибки выплат T-Invest."""
import json
import subprocess
from pathlib import Path

import pandas as pd
import pytest

from core.data import iss, tinvest

ROOT = Path(__file__).resolve().parents[1]


def _candles(monkeypatch, secid, rows, interval="D"):
    df = pd.DataFrame(rows, columns=["begin", "end", "close"])
    for c in ("open", "high", "low"):
        df[c] = df["close"]
    df["value"], df["volume"] = 1, 10
    monkeypatch.setattr(iss, "_paged", lambda *a, **k: df.copy())
    return iss.candles(secid, "2000-01-01", "2026-01-01", interval, "stock", "shares", "TQBR")


def test_candles_before_event_are_in_current_shares(monkeypatch):
    rows = [("2024-08-15 00:00:00", "2024-08-15 23:59:59", 4680), ("2024-08-22 00:00:00", "2024-08-22 23:59:59", 714)]
    c = _candles(monkeypatch, "BELU", rows)
    assert c["close"].tolist() == [585, 714] and c["high"].tolist() == [585, 714] and c["volume"].tolist() == [10, 10]
    assert _candles(monkeypatch, "SBER", rows)["close"].tolist() == [4680, 714]


def test_monthly_candle_of_event_month_keeps_close(monkeypatch):
    c = _candles(monkeypatch, "BELU", [("2024-07-01 00:00:00", "2024-07-31 23:59:59", 5106),
                                       ("2024-08-01 00:00:00", "2024-08-30 23:59:59", 601)], "M")
    assert c["close"].tolist() == [638.25, 601]


def test_splits_list_has_missing_events(monkeypatch):
    monkeypatch.setattr(iss, "get_json", lambda *a, **k: {"splits": {
        "columns": ["tradedate", "secid", "before", "after"], "data": [["2024-04-08", "GMKN", 1, 100]]}})
    iss._all_splits.cache_clear()
    try:
        s = iss.splits()
        assert set(s["secid"]) == {"GMKN", "BELU", "IRAO"}
        assert iss.splits("IRAO")[["before", "after"]].values.tolist() == [[100, 1]]
    finally:
        iss._all_splits.cache_clear()


def test_js_and_python_lists_match():
    js = subprocess.run(["node", "--input-type=module", "-e",
                         "import {UNADJUSTED_SPLITS as U} from './web/lib/data.js'; console.log(JSON.stringify(U))"],
                        cwd=ROOT, capture_output=True, text=True, check=True).stdout
    assert {k: [(e["date"], e["before"], e["after"]) for e in v] for k, v in json.loads(js).items()} == iss.UNADJUSTED_SPLITS


def _d(date, value):
    return {"record_date": date, "value": value, "currency": "RUB"}


def test_fix_dividends_to_current_shares_once():
    rows = [_d("2023-12-25", 20.0), _d("2025-06-01", 3.0)]
    once = tinvest.fix_dividends("GEMA", rows)
    assert [r["value"] for r in once] == [2.0, 3.0]
    assert tinvest.fix_dividends("GEMA", once) == once            # прежний файл подставлен при сбое — второй раз не делим
    assert tinvest.fix_dividends("SBER", rows) == rows
    assert [r["value"] for r in tinvest.fix_dividends("BELU", [_d("2024-05-13", 225.0), _d("2024-10-11", 12.5)])] == \
        pytest.approx([28.125, 12.5])


def test_fix_dividends_drops_phantom():
    rows = [_d("2022-06-09", 0.11), _d("2022-06-12", 23.6)]
    assert tinvest.fix_dividends("BSPBP", rows) == rows[:1]
