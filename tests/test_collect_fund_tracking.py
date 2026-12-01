"""scripts/collect_fund_tracking.py: iNAV, запасной путь, качество, защита файла. Сеть подменена."""
import json

import numpy as np
import pandas as pd
import pytest

from scripts import collect_fund_tracking as cft

DATES = pd.bdate_range("2025-01-01", periods=120)


def ser(vals=None, dates=DATES):
    vals = np.linspace(100, 110, len(dates)) if vals is None else vals
    return pd.Series(vals, index=dates, dtype=float)


def bench(**kw):
    return {"ticker": "TKFD", "name": "n", "index_code": "IDX", "commission_pct": 0.5, **kw}


@pytest.fixture
def fake_iss(monkeypatch):
    """Подмена core.data.iss: по умолчанию iNAV TKFDA есть, поиск пуст."""
    calls = []

    def index_history(sid, start, *a, **k):
        calls.append(sid)
        if sid in ("IDX", "TKFDA"):
            return ser()
        raise RuntimeError(f"нет {sid}")

    monkeypatch.setattr(cft.iss, "index_history", index_history)
    monkeypatch.setattr(cft.iss, "search", lambda q, *a, **k: pd.DataFrame(columns=["secid", "shortname"]))
    monkeypatch.setattr(cft, "fund_prices", lambda tk, start: ser())
    return calls


# ---------- inav_prices ----------

def test_inav_found_by_ticker_a(fake_iss):
    rec, why = cft.build_fund(bench(), "2025-01-01")
    assert why is None and rec["price_basis"] == "inav"
    assert "TKFDA" in fake_iss


def test_inav_candidate_exception_goes_to_next(monkeypatch, fake_iss):
    monkeypatch.setattr(cft.iss, "search", lambda q, *a, **k: pd.DataFrame(
        {"secid": ["INAVX"], "shortname": ["iNAV TKFD"]}))

    def ih(sid, start, *a, **k):
        if sid in ("IDX", "INAVX"):
            return ser()
        raise RuntimeError("упал")  # TKFDA

    monkeypatch.setattr(cft.iss, "index_history", ih)
    s, jump, _ = cft.inav_prices("TKFD", "2025-01-01", ser())
    assert s is not None and not jump


def test_all_inav_fail_falls_back_to_market(monkeypatch, fake_iss):
    monkeypatch.setattr(cft.iss, "index_history",
                        lambda sid, *a, **k: ser() if sid == "IDX" else (_ for _ in ()).throw(RuntimeError("x")))
    rec, why = cft.build_fund(bench(), "2025-01-01")
    assert why is None and rec["price_basis"] == "market"
    assert "Нет iNAV" in rec["quality_note"]


def test_inav_too_few_common_dates_is_none(monkeypatch):
    monkeypatch.setattr(cft.iss, "index_history", lambda *a, **k: ser(dates=DATES[:cft.MIN_INAV_COMMON - 1]))
    monkeypatch.setattr(cft.iss, "search", lambda *a, **k: pd.DataFrame(columns=["secid", "shortname"]))
    assert cft.inav_prices("TKFD", "2025-01-01", ser()) == (None, False, False)


def test_leading_jump_dropped(monkeypatch):
    vals = np.r_[271.0, np.linspace(10, 11, len(DATES) - 1)]
    monkeypatch.setattr(cft.iss, "index_history", lambda *a, **k: ser(vals))
    monkeypatch.setattr(cft.iss, "search", lambda *a, **k: pd.DataFrame(columns=["secid", "shortname"]))
    s, jump, _ = cft.inav_prices("TKFD", "2025-01-01", ser())
    assert len(s) == len(DATES) - 1 and s.iloc[0] == 10.0 and jump is False


def test_midseries_jump_only_flagged(monkeypatch):
    vals = np.r_[np.full(60, 10.0), np.full(len(DATES) - 60, 20.0)]
    monkeypatch.setattr(cft.iss, "index_history", lambda *a, **k: ser(vals))
    monkeypatch.setattr(cft.iss, "search", lambda *a, **k: pd.DataFrame(columns=["secid", "shortname"]))
    s, jump, _ = cft.inav_prices("TKFD", "2025-01-01", ser())
    assert len(s) == len(DATES) and jump is True


# ---------- build_fund: пропуски ----------

def test_build_fund_skips(fake_iss):
    assert cft.build_fund(bench(ticker=None), "2025-01-01")[0] is None
    rec, why = cft.build_fund(bench(index_code="BAD"), "2025-01-01")
    assert rec is None and "BAD" in why


# ---------- quality_note ----------

P_OK = {"r2": 0.99, "td_ann": -0.005}


def test_quality_note_clean():
    assert cft.quality_note("inav", P_OK, 0.005) is None


def test_quality_note_weak_r2():
    assert cft.quality_note("inav", {"r2": 0.79, "td_ann": -0.005}, 0.005).startswith("Слабая связь")
    assert cft.quality_note("inav", {"r2": None, "td_ann": 0.0}, None).startswith("Слабая связь")


def test_quality_note_td_vs_commission():
    # |−0.05| − 0.01 = 0.04 > 0.03
    assert "TD заметно отличается" in cft.quality_note("inav", {"r2": 0.99, "td_ann": -0.05}, 0.01)
    # ровно 0.03 — ещё норма
    assert cft.quality_note("inav", {"r2": 0.99, "td_ann": -0.04}, 0.01) is None
    # без комиссии не сравниваем
    assert cft.quality_note("inav", {"r2": 0.99, "td_ann": -0.5}, None) is None


def test_quality_note_market_jump_mapping():
    n = cft.quality_note("market", P_OK, 0.005, jump=True, mapping="ручная пометка")
    assert n == "Нет iNAV: считано по рыночной цене; скачок цены в ряду iNAV; Ручная пометка"


def test_quality_note_no_1y():
    assert cft.quality_note("inav", None, 0.005) is None


# ---------- main: защита файла ----------

@pytest.fixture
def datadir(tmp_path, monkeypatch):
    monkeypatch.setattr(cft, "DATA", tmp_path)
    (tmp_path / "fund_benchmarks.json").write_text(json.dumps([bench(ticker=f"T{i}") for i in range(4)]))
    return tmp_path


def _prev(datadir, n):
    t = datadir / "fund_tracking.json"
    t.write_text(json.dumps({"funds": [{}] * n}))
    return t, t.read_text()


def _build(ok):
    return lambda b, start: ({"ticker": b["ticker"]}, None) if ok(b) else (None, "нет")


def test_main_zero_funds_keeps_file(datadir, monkeypatch):
    t, before = _prev(datadir, 4)
    monkeypatch.setattr(cft, "build_fund", _build(lambda b: False))
    assert cft.main() == 1
    assert t.read_text() == before


def test_main_less_than_half_keeps_file(datadir, monkeypatch):
    t, before = _prev(datadir, 10)
    monkeypatch.setattr(cft, "build_fund", _build(lambda b: b["ticker"] == "T0"))  # 1 < 5
    assert cft.main() == 1
    assert t.read_text() == before


def test_main_no_prev_file_writes(datadir, monkeypatch):
    monkeypatch.setattr(cft, "build_fund", _build(lambda b: b["ticker"] in ("T0", "T1")))
    assert cft.main() == 0
    out = json.loads((datadir / "fund_tracking.json").read_text())
    assert [f["ticker"] for f in out["funds"]] == ["T0", "T1"]
    assert len(out["skipped"]) == 2 and out["history_years"] == cft.YEARS == 2
    assert not (datadir / "fund_tracking.json.tmp").exists()


def test_main_half_of_prev_is_enough(datadir, monkeypatch):
    _prev(datadir, 4)
    monkeypatch.setattr(cft, "build_fund", _build(lambda b: b["ticker"] in ("T0", "T1")))  # 2 >= 2
    assert cft.main() == 0


# ---------- tradingsession ----------

def _recorder(monkeypatch, empty_ts1=False):
    log = []

    def ih(sid, start, *a, tradingsession=None, **k):
        log.append((sid, tradingsession))
        if sid == "TKFDA" and empty_ts1 and tradingsession == 1:
            return ser().iloc[:0]
        return ser()

    monkeypatch.setattr(cft.iss, "index_history", ih)
    monkeypatch.setattr(cft.iss, "search", lambda *a, **k: pd.DataFrame(columns=["secid", "shortname"]))
    monkeypatch.setattr(cft, "fund_prices", lambda tk, start: ser())
    return log


def test_inav_uses_tradingsession_1_for_other_index(monkeypatch):
    log = _recorder(monkeypatch)
    rec, _ = cft.build_fund(bench(index_code="MCFTR"), "2025-01-01")
    assert ("TKFDA", 1) in log and ("TKFDA", None) not in log
    assert rec["price_basis"] == "inav" and rec["quality_note"] is None


def test_inav_no_tradingsession_for_mcf2tr(monkeypatch):
    log = _recorder(monkeypatch)
    rec, _ = cft.build_fund(bench(index_code="MCF2TR"), "2025-01-01")
    assert ("TKFDA", None) in log and all(ts is None for sid, ts in log if sid == "TKFDA")
    assert rec["quality_note"] is None  # для MCF2TR «все сессии» — штатный режим, без пометки


def test_empty_ts1_falls_back_with_note(monkeypatch):
    log = _recorder(monkeypatch, empty_ts1=True)
    rec, _ = cft.build_fund(bench(index_code="MCFTR"), "2025-01-01")
    assert log.index(("TKFDA", 1)) < log.index(("TKFDA", None))
    assert rec["price_basis"] == "inav" and "iNAV за все сессии" in rec["quality_note"]


# ---------- core.data.iss.index_history: параметр tradingsession ----------

def _params_of(monkeypatch, **kw):
    from core.data import iss as real
    seen = {}

    def paged(path, params, *a, **k):
        seen.update(params)
        return pd.DataFrame({"TRADEDATE": ["2025-01-01"], "CLOSE": [1.0]})

    monkeypatch.setattr(real, "_paged", paged)
    real.index_history("X", "2025-01-01", "2025-01-02", **kw)
    return seen


def test_iss_index_history_tradingsession_only_if_set(monkeypatch):
    assert "tradingsession" not in _params_of(monkeypatch)
    assert _params_of(monkeypatch, tradingsession=1)["tradingsession"] == 1
