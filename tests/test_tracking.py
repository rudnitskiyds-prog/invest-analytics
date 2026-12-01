"""Tracking Difference / Tracking Error: core/analytics/tracking.py и контракт public/data/fund_tracking.json."""
import json
import math
from pathlib import Path

# Эталоны Excel посчитаны с √248; платформа аннуализирует по 252 торговым дням
K252 = math.sqrt(252 / 248)

import numpy as np
import pandas as pd
import pytest

from core.analytics.tracking import (common_prices, daily_series, period_window,
                                     tracking_report, tracking_stats, yearfrac_30_360)

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "tests" / "fixtures" / "tracking"
PERIODS = ["1M", "3M", "6M", "1Y", "all"]
TOL = 1e-6


def load(name):
    df = pd.read_csv(FIX / f"{name}.csv", parse_dates=["date"])
    return df.set_index("date")["close"]


def excel_window(fund, index):
    s, e = pd.Timestamp("2024-11-28"), pd.Timestamp("2025-11-28")
    return fund[s:e], index[s:e]


def stats(fund, index, commission):
    f, i = excel_window(load(fund), load(index))
    return tracking_report(f, i, commission)["all"]


# ---------- сверка с Excel ----------

def test_excel_sbmx_mcftr():
    s = stats("SBMX", "MCFTR", 0.0095)
    for k, v in dict(td_ann=-0.011713, te_ann=0.005549 * K252, sd_index=0.262782 * K252, sd_fund=0.261625 * K252,
                     r2=0.999572, td_net_ann=-0.002213).items():
        assert s[k] == pytest.approx(v, abs=TOL), k
    assert s["n_obs"] == 247


def test_excel_eqmx_mcf2tr():
    s = stats("EQMX", "MCF2TR", 0.0067)
    assert s["td_ann"] == pytest.approx(-0.014393, abs=TOL)
    assert s["te_ann"] == pytest.approx(0.006757 * K252, abs=TOL)


def test_excel_tmos_mcftr():
    s = stats("TMOS", "MCFTR", 0.0079)
    for k, v in dict(td_ann=-0.006657, td_net_ann=0.001243, sd_fund=0.258158 * K252, r2=0.999327).items():
        assert s[k] == pytest.approx(v, abs=TOL), k
    assert s["n_obs"] == 255
    # Excel считал TE с sqrt(256); проверяем по формуле std(ddof=1)*sqrt(252)
    f, i = excel_window(load("TMOS"), load("MCFTR"))
    p = common_prices(f, i)
    r = p.pct_change().dropna()
    expected = (r["fund"] - r["index"]).std(ddof=1) * math.sqrt(252)
    assert expected == pytest.approx(0.006834 * K252, abs=TOL)
    assert s["te_ann"] == pytest.approx(expected, abs=1e-12)


# ---------- yearfrac 30/360 US ----------

@pytest.mark.parametrize("d1,d2,exp", [
    ("2024-11-28", "2025-11-28", 1.0),
    ("2025-01-31", "2025-03-31", 60 / 360),      # 31 -> 30 в обеих датах
    ("2025-01-30", "2025-03-31", 60 / 360),      # d1=30: d2 31 -> 30
    ("2025-01-15", "2025-03-31", 76 / 360),      # d1<30: 31 остаётся
    ("2025-02-28", "2025-03-31", 30 / 360),      # конец февраля (невисокосный) -> 30; 31 -> 30
    ("2024-02-29", "2024-03-31", 30 / 360),      # конец февраля високосного -> 30
    ("2024-02-28", "2024-03-28", 30 / 360),      # 28 февраля високосного - не конец месяца
    ("2024-01-01", "2025-01-01", 1.0),           # високосный год всё равно 360 дней
    ("2025-03-10", "2025-03-10", 0.0),
])
def test_yearfrac(d1, d2, exp):
    assert yearfrac_30_360(d1, d2) == pytest.approx(exp, abs=1e-12)


# ---------- окна ----------

def test_period_windows_calendar_months():
    idx = pd.bdate_range("2024-01-01", "2025-03-31")
    p = pd.DataFrame({"fund": 1.0, "index": 1.0}, index=idx)
    last = idx[-1]  # 2025-03-31
    assert period_window(p, "1M").index[0] == pd.Timestamp("2025-02-28")  # 31.03 - 1 мес = 28.02
    assert period_window(p, "3M").index[0] == pd.Timestamp("2024-12-31")
    assert period_window(p, "6M").index[0] == pd.Timestamp("2024-09-30")
    assert period_window(p, "1Y").index[0] == pd.Timestamp("2024-04-01")
    assert len(period_window(p, "all")) == len(p)
    assert period_window(p, "1M").index[-1] == last


def test_window_start_skips_to_next_common_date():
    # 31.03 - 1 мес = 28.02 (пятница, торговый); сдвинем: убираем 28.02 из ряда -> старт 03.03
    idx = pd.bdate_range("2025-01-01", "2025-03-31").drop(pd.Timestamp("2025-02-28"))
    p = pd.DataFrame({"fund": 1.0, "index": 1.0}, index=idx)
    assert period_window(p, "1M").index[0] == pd.Timestamp("2025-03-03")


# ---------- краевые случаи ----------

def _series(vals, dates):
    return pd.Series(vals, index=pd.to_datetime(dates), dtype=float)


def test_less_than_3_common_dates_gives_none():
    f = _series([1, 2, 3], ["2025-01-01", "2025-01-02", "2025-01-03"])
    i = _series([1, 2, 3], ["2025-01-01", "2025-01-02", "2025-02-03"])
    assert tracking_report(f, i, 0.01) == {k: None for k in PERIODS}
    assert tracking_report(f.iloc[:0], i.iloc[:0], 0.01) == {k: None for k in PERIODS}


def test_commission_none():
    idx = pd.bdate_range("2025-01-01", periods=30)
    rng = np.random.default_rng(0)
    f = pd.Series(100 * np.cumprod(1 + rng.normal(0, .01, 30)), index=idx)
    i = pd.Series(100 * np.cumprod(1 + rng.normal(0, .01, 30)), index=idx)
    rep = tracking_report(f, i, None)
    assert rep["all"]["td_net_ann"] is None
    assert tracking_report(f, i, 0.01)["all"]["td_net_ann"] == pytest.approx(rep["all"]["td_ann"] + 0.01)


def test_hand_computed_small_example():
    # 4 общие даты, ровно 30 дней по 30/360 => years = 1/12... берём 360 дней: 2024-01-01 .. 2025-01-01
    d = ["2024-01-01", "2024-04-01", "2024-07-01", "2025-01-01"]
    f = _series([100, 110, 121, 133.1], d)   # +10% каждый шаг
    i = _series([100, 100, 100, 100], d)     # константа
    s = tracking_stats(common_prices(f, i), 0.005)
    assert s["years"] == pytest.approx(1.0)
    assert s["fund_ret"] == pytest.approx(0.331)
    assert s["index_ret_ann"] == pytest.approx(0.0)
    assert s["td_ann"] == pytest.approx(0.331)
    assert s["td_net_ann"] == pytest.approx(0.336)
    assert s["n_obs"] == 3
    # нулевая волатильность индекса и фонда: корреляция не определена -> r2 None, sd = 0
    assert s["sd_index"] == 0.0
    assert s["r2"] is None
    # доходности фонда одинаковы (0.1) -> sd_fund = 0
    assert s["sd_fund"] == pytest.approx(0.0, abs=1e-12)


def test_identical_series_zero_td_te():
    idx = pd.bdate_range("2025-01-01", periods=20)
    rng = np.random.default_rng(1)
    f = pd.Series(100 * np.cumprod(1 + rng.normal(0, .01, 20)), index=idx)
    s = tracking_stats(common_prices(f, f.copy()), 0.0)
    assert s["td_ann"] == pytest.approx(0, abs=1e-12)
    assert s["te_ann"] == pytest.approx(0, abs=1e-12)
    assert s["r2"] == pytest.approx(1.0)


def test_returns_only_on_common_dates():
    d_f = ["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-06", "2025-01-07"]
    d_i = ["2025-01-01", "2025-01-03", "2025-01-04", "2025-01-06", "2025-01-07"]
    f = _series([100, 101, 102, 110, 111], d_f)
    i = _series([200, 202, 999, 220, 222], d_i)
    p = common_prices(f, i)
    assert list(p.index.strftime("%Y-%m-%d")) == ["2025-01-01", "2025-01-03", "2025-01-06", "2025-01-07"]
    s = tracking_stats(p)
    r_f = np.array([102 / 100 - 1, 110 / 102 - 1, 111 / 110 - 1])
    r_i = np.array([202 / 200 - 1, 220 / 202 - 1, 222 / 220 - 1])
    k = math.sqrt(252)
    assert s["n_obs"] == 3
    assert s["sd_fund"] == pytest.approx(r_f.std(ddof=1) * k)
    assert s["sd_index"] == pytest.approx(r_i.std(ddof=1) * k)
    assert s["te_ann"] == pytest.approx((r_f - r_i).std(ddof=1) * k)
    assert s["r2"] == pytest.approx(np.corrcoef(r_f, r_i)[0, 1] ** 2)
    assert s["td_total"] == pytest.approx(111 / 100 - 222 / 200)


def test_common_prices_drops_nan_and_nonpositive():
    d = ["2025-01-01", "2025-01-02", "2025-01-03"]
    f = _series([1, np.nan, 3], d)
    i = _series([1, 2, 0], d)
    assert len(common_prices(f, i)) == 1


def test_daily_series_shape():
    f, i = load("SBMX"), load("MCFTR")
    ds = daily_series(f, i, "1M")
    n = len(ds["dates"])
    assert n > 3 and n == len(ds["fund_nav100"]) == len(ds["index_nav100"]) == len(ds["td_daily"]) == len(ds["fund_price"]) == len(ds["index_level"])
    assert ds["fund_nav100"][0] == ds["index_nav100"][0] == 100.0
    assert ds["td_daily"][0] == 0
    assert ds["fund_price"][0] > 0 and ds["index_level"][0] > 0   # исходные значения для графика с двумя шкалами
    empty = daily_series(f.iloc[:0], i.iloc[:0])
    assert empty == {"dates": [], "fund_nav100": [], "index_nav100": [], "td_daily": [], "fund_price": [], "index_level": []}


# ---------- контракт public/data ----------

def _load_json(name):
    return json.loads((ROOT / "public" / "data" / name).read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def tracking():
    return _load_json("fund_tracking.json")


def test_contract_top_level(tracking):
    for k in ("updated", "source", "periods", "funds", "skipped", "history_years"):
        assert k in tracking
    assert tracking["periods"] == PERIODS
    assert tracking["history_years"] == 2
    assert isinstance(tracking["funds"], list) and tracking["funds"]


PERIOD_KEYS = ("fund_ret", "index_ret", "td_total", "td_ann", "te_ann", "years", "n_obs")


def test_contract_funds(tracking):
    for f in tracking["funds"]:
        t = f["ticker"]
        for k in ("ticker", "name", "index_code", "commission_pct", "periods", "series",
                  "quality_note", "price_basis"):
            assert k in f, (t, k)
        assert f["quality_note"] is None or isinstance(f["quality_note"], str), t
        assert f["price_basis"] in ("inav", "market"), t
        assert set(f["periods"]) <= set(PERIODS), t
        assert {"1Y", "all"} <= set(f["periods"]), t
        for per, st in f["periods"].items():
            if st is None:
                continue
            for k in PERIOD_KEYS:
                assert k in st, (t, per, k)
            assert st["te_ann"] >= 0
            assert st["r2"] is None or 0 <= st["r2"] <= 1, (t, per)
            assert -1 < st["fund_ret"] < 10 and -1 < st["index_ret"] < 10, (t, per)  # доли, не проценты
            if per in ("1Y", "all"):  # на коротких окнах годовое выражение может быть большим
                assert st["td_ann"] is not None and abs(st["td_ann"]) < 0.5, (t, per)
                assert st["te_ann"] < 0.5, (t, per)
        s = f["series"]
        n = len(s["dates"])
        assert n == len(s["fund_nav100"]) == len(s["index_nav100"]) == len(s["td_daily"]), t


def test_contract_benchmarks_and_skipped(tracking):
    bench = {b["ticker"] for b in _load_json("fund_benchmarks.json") if b.get("ticker")}
    funds = {f["ticker"] for f in tracking["funds"]}
    skipped = {s["ticker"] for s in tracking["skipped"]}
    assert funds <= bench, funds - bench
    assert not funds & skipped, funds & skipped
