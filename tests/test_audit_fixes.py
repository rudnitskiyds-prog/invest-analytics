"""Исправления аудита сайта: комиссии ПИФ, чистка доходностей, неликвидные ряды, рубли по курсу ЦБ, TWR, сплиты.

Все значения посчитаны вручную, сеть подменена.
"""
import json

import numpy as np
import pandas as pd
import pytest

from core.analytics import metrics as m
from core.analytics.backtest import BacktestConfig, run_backtest
from core.portfolio.ledger import apply_splits, positions
from scripts import collect_data as cd
from scripts import collect_fund_aum as aum_mod
from scripts import collect_fund_tracking as cft
from scripts import collect_uk_nav as ukn
from scripts import collect_zpif_stats as zp
from scripts import import_cbr_funds as imp
from ui import common

SCHA = "от среднегодовой СЧА"


# ------------------------------------------------------------------ комиссии ПИФ
@pytest.mark.parametrize("text,want", [
    (f"1,5% {SCHA}", 1.5),
    ("не более 2 % стоимости чистых активов", 2.0),
    (f"1% {SCHA};", 1.0),
    (f"• 0,1% {SCHA} — первые 3 месяца после завершения формирования • 1,5% {SCHA} — после 3 месяцев", 1.5),
    (f"1,02% {SCHA} (до 01.01.2013); 0,86% {SCHA} (с 01.01.2013)", 0.86),
    (f"• 2,5% {SCHA} — до 01 ноября 2020 года • 1,5% {SCHA} — с 01 ноября 2020 года по 31 октября 2023 года "
     f"• 2% {SCHA} — с 01 ноября 2023 года", 2.0),
    (f"• 2% {SCHA} — до 01.01.2020 • 1% {SCHA} — с 01.01.2020 по 31.12.2025", None),   # у последней ступени есть конец
    (f"• 2% {SCHA} для класса А • 1% {SCHA} для класса Б", None),                       # ступени не по времени
    (f"1% {SCHA}, но не менее 500 000 рублей", None),
    (f"1% {SCHA} и 20% от дохода", None),
    ("1% от дохода", None),
    ("не предусмотрено", None), ("", None), (None, None),
])
def test_fee_uk_pct(text, want):
    assert imp.fee_uk_pct(text) == want


@pytest.mark.parametrize("uk,infra,other,want", [
    ("1,5% от СЧА", "0,5% от СЧА", "0,3% от СЧА", 2.3),
    ("1,5% от СЧА", "не предусмотрено", "Не предусмотрено ", 1.5),
    ("1% от СЧА", "0,1% от СЧА", "90% от СЧА", 1.1),     # формальный потолок прочих расходов не прибавляется
    ("1% от СЧА", "0,1% от СЧА", "10% от СЧА", 1.1),     # потолок 10 % — тоже формальный
    ("1% от СЧА", None, "1% от СЧА", None),
    ("1% от СЧА", "5 000 рублей", "1% от СЧА", None),
    ("не предусмотрено", "1% от СЧА", "1% от СЧА", None),
])
def test_fee_total_pct(uk, infra, other, want):
    assert imp.fee_total_pct(uk, infra, other) == want


def test_parse_fee_fields_and_income_payout():
    row = [None] * 25
    row[0:7] = ["1", "Фонд", "RU000A0TEST1", "Открытый", "Рыночный", "Сформирован", "УК"]
    row[13], row[15], row[16], row[17] = "1% от СЧА", "0,2% от СЧА", "0,3% от СЧА", "Предусмотрено"
    other = list(row)
    other[2], other[17] = "RU000A0TEST2", "не предусмотрено"

    class WS:
        def iter_rows(self, values_only):
            return [[None], ["на 30.11.2026"]] + [[None]] * (imp.HEADER_ROW - 2) + [row, other]

    funds = imp.parse(type("WB", (), {"worksheets": [WS()]})())["funds"]
    assert (funds[0]["fee_uk_pct"], funds[0]["fee_total_pct"], funds[0]["income_payout"]) == (1.0, 1.5, True)
    assert funds[1]["income_payout"] is False and "fee_max_pct" not in funds[0]


# ------------------------------------------------------------------ доходности облигаций
def _bonds(*pairs):
    return [{"yield": y, "volume_rub": v} for y, v in pairs]


def test_clean_bond_yields_bounds_and_volume():
    rows = _bonds((-0.10, 1), (1.00, 1), (-0.1001, 1), (1.0001, 1), (0.15, 0), (0.15, None), (None, 1))
    assert [r["yield"] for r in cd.clean_bond_yields(rows)] == [-0.10, 1.00, None, None, None, None, None]


def test_clean_bond_yields_start_of_day_keeps_untraded():
    rows = cd.clean_bond_yields(_bonds((0.1, 1), (0.2, 0), (0.3, 0), (5.0, 0)))   # сделки у 1/4 < 1/3
    assert [r["yield"] for r in rows] == [0.1, 0.2, 0.3, None]
    rows = cd.clean_bond_yields(_bonds((0.1, 1), (0.2, 0), (0.3, 0)))             # ровно треть — правило действует
    assert [r["yield"] for r in rows] == [0.1, None, None]
    assert cd.clean_bond_yields([]) == []


# ------------------------------------------------------------------ неликвидные ряды и фонды с выплатами
def _months(values, end="2026-11-30"):
    return pd.Series(values, index=pd.date_range(end=end, periods=len(values), freq="ME"), dtype=float)


def test_illiquid():
    till = pd.Timestamp("2026-11-30")
    ok = _months([100.0] * 13)
    assert zp.illiquid(ok, till) is None
    assert "мало месяцев" in zp.illiquid(ok.drop(ok.index[[3, 5]]), till)             # 11 из 13 < 0,9
    assert zp.illiquid(ok.drop(ok.index[3]), till) is None                             # 12 из 13
    assert "мало месяцев" in zp.illiquid(_months([100.0] * 13, "2026-06-30"), till)    # давно нет сделок
    assert zp.illiquid(_months([100.0] * 12 + [150.0]), till) is None                  # ровно +50 %
    assert "скачок" in zp.illiquid(_months([100.0] * 12 + [151.0]), till)
    assert "скачок" in zp.illiquid(_months([100.0] * 12 + [49.0]), till)
    # цена за 12 мес. 0 %, пай по ЦБ +30 % — расхождение больше 25 п.п.
    assert "ЦБ" in zp.illiquid(ok, till, 0.30, "2026-11-30")
    assert zp.illiquid(ok, till, 0.25, "2026-11-30") is None
    assert zp.illiquid(ok, till, 0.30, None) is None
    assert zp.illiquid(ok, till, 0.30, "2027-05-31") is None                           # нет цены на дату ЦБ


def test_zpif_main_drops_illiquid_and_keeps_months(tmp_path, monkeypatch):
    till = pd.Timestamp.today().normalize().replace(day=1) - pd.Timedelta(days=1)
    good = _months([100 * 1.01 ** i for i in range(14)], till)
    jumpy = _months([100.0] * 13 + [300.0], till)
    fund = {"type": "Закрытый", "status": "Сформирован"}
    files = {"symbol_stats": {}, "risk_free": {},
             "cbr_funds": {"funds": [{**fund, "isin": "RU_GOOD"}, {**fund, "isin": "RU_JUMP"}]}}
    monkeypatch.setattr(zp, "DATA", tmp_path)
    monkeypatch.setattr(zp, "_load", lambda n: files.get(n, {}))
    monkeypatch.setattr(zp, "find", lambda isin: (isin, "TQPI"))
    monkeypatch.setattr(zp.iss, "monthly_closes", lambda secid, *a, **k: {"RU_GOOD": good, "RU_JUMP": jumpy}[secid])
    assert zp.main() == 0
    items = json.loads((tmp_path / "zpif_stats.json").read_text(encoding="utf-8"))["items"]
    assert list(items) == ["RU_GOOD"]
    assert items["RU_GOOD"]["months"] == 13          # целое число месяцев не превращается в null


def test_pays_income():
    assert ukn.pays_income({"income_payout": True})
    assert ukn.pays_income({"name": "Рентный фонд С ВЫПЛАТОЙ дохода"})
    assert ukn.pays_income({"name": "Облигации с выплатами"})
    assert not ukn.pays_income({"name": "Акции", "income_payout": False})
    assert not ukn.pays_income({})


def test_uk_nav_main_blanks_metrics_for_payout_funds(tmp_path, monkeypatch):
    nav = {d.strftime("%Y-%m-%d"): 100 * 1.01 ** i
           for i, d in enumerate(pd.date_range(end=pd.Timestamp.today() - pd.offsets.MonthEnd(1), periods=15, freq="ME"))}
    fund = {"uk": "УК", "type": "Открытый", "status": "Сформирован"}
    files = {"cbr_funds": {"funds": [{**fund, "isin": "RU_A", "income_payout": False},
                                     {**fund, "isin": "RU_B", "income_payout": True}]}}
    monkeypatch.setattr(ukn, "DATA", tmp_path)
    monkeypatch.setattr(ukn, "_load", lambda n: files.get(n, {}))
    monkeypatch.setattr(ukn, "_rf_series", lambda: pd.Series(dtype=float))
    monkeypatch.setattr(ukn.uk_nav, "PARSERS",
                        {"УК": lambda funds: {f["isin"]: {"nav": nav, "source_url": "u", "aum_rub": 1.0} for f in funds}})
    assert ukn.main() == 0
    out = json.loads((tmp_path / "uk_nav.json").read_text(encoding="utf-8"))["funds"]
    assert out["RU_A"]["cagr"] == pytest.approx(1.01 ** 12 - 1, abs=0.01)
    assert all(out["RU_B"][k] is None for k in ("cagr", "volatility", "max_drawdown", "sharpe", "sortino"))
    assert out["RU_B"]["months"] and out["RU_B"]["nav"]


# ------------------------------------------------------------------ СЧА и индексы в рублях
def test_to_rub_uses_rate_set_after_the_day(monkeypatch):
    # курс по итогам дня датирован следующим рабочим днём; для 14.01 его ещё нет
    rate = pd.Series([80.0, 90.0, 100.0], index=pd.to_datetime(["2025-01-10", "2025-01-11", "2025-01-14"]))
    monkeypatch.setattr(cft.cbr, "currency_rate", lambda *a: rate)
    idx = pd.Series([1.0, 2.0, 3.0], index=pd.to_datetime(["2025-01-10", "2025-01-13", "2025-01-14"]))
    got = cft.to_rub(idx, "USD", "2025-01-01")
    assert list(got.index.strftime("%d")) == ["10", "13"]
    assert list(got) == [90.0, 200.0]


def _fake_tracking(monkeypatch, rate):
    dates = pd.bdate_range("2025-01-01", periods=120)
    level = pd.Series(np.linspace(100, 110, 120), index=dates)
    monkeypatch.setattr(cft.iss, "index_history", lambda sid, *a, **k: level * (90 if sid.endswith("A") else 1))
    monkeypatch.setattr(cft.iss, "search", lambda q: pd.DataFrame(columns=["secid", "name"]))
    monkeypatch.setattr(cft.cbr, "currency_rate", rate)


def test_build_fund_converts_foreign_index(monkeypatch):
    _fake_tracking(monkeypatch, lambda *a: pd.Series(90.0, index=pd.bdate_range("2024-12-01", "2025-12-31")))
    rec, why = cft.build_fund({"ticker": "TKFD", "index_code": "RUCEU", "commission_pct": 0.5}, "2025-01-01")
    assert why is None and rec["index_currency"] == "USD"
    assert "в рубли по курсу ЦБ" in rec["quality_note"]
    # фонд = индекс × 90 ₽, поэтому после пересчёта отставание нулевое
    assert rec["periods"]["all"]["td_total"] == pytest.approx(0, abs=1e-9)
    assert rec["series"]["index_level"][-1] == pytest.approx(110 * 90)


def test_build_fund_without_rate_is_skipped(monkeypatch):
    def boom(*a):
        raise OSError("cbr.ru недоступен")

    _fake_tracking(monkeypatch, boom)
    rec, why = cft.build_fund({"ticker": "TKFD", "index_code": "RUCNYTR"}, "2025-01-01")
    assert rec is None and "нет курса ЦБ" in why


def test_platform_commissions_order_and_zeros(monkeypatch):
    files = {"tinvest_etfs": [{"ticker": "A", "isin": "I1", "fixed_commission": 1.0},
                              {"ticker": "B", "isin": "I2", "fixed_commission": 2.0},
                              {"ticker": "C", "isin": "I3", "fixed_commission": 0}, {"ticker": "D", "isin": "I4"}],
             "rusetfs_funds": [{"ticker": "A", "commission_pct": 0.5}, {"ticker": "B", "commission_pct": 0}],
             "cbr_funds": [{"isin": "I3", "fee_total_pct": 3.0}]}
    monkeypatch.setattr(cft, "_data", lambda name, key="data": files[name])
    assert cft.platform_commissions() == {"A": 0.5, "B": 2.0, "C": 3.0}


def _inav(monkeypatch, frame, rate=lambda cur, day: {"RUB": 1.0, "USD": 80.0}[cur]):
    monkeypatch.setattr(aum_mod.iss, "search", lambda q: pd.DataFrame(columns=["secid", "name"]))
    monkeypatch.setattr(aum_mod.iss, "history", lambda *a, **k: frame)
    monkeypatch.setattr(aum_mod.cbr, "currency_rate_on", rate)


def test_aum_converts_to_rub_on_same_date(monkeypatch):
    idx = pd.to_datetime(["2025-01-09", "2025-01-10", "2025-01-13"])
    seen = []
    _inav(monkeypatch, pd.DataFrame({"CAPITALIZATION": [5.0, 10.0, 0.0], "CURRENCYID": ["USD"] * 3}, index=idx),
          lambda cur, day: seen.append((cur, day)) or 80.0)
    assert aum_mod.aum("FND", "2025-01-01") == (800.0, "2025-01-10", "FNDA", "USD")
    assert seen == [("USD", "2025-01-10")]


def test_aum_rub_and_failures(monkeypatch):
    idx = pd.to_datetime(["2025-01-10"])
    _inav(monkeypatch, pd.DataFrame({"CAPITALIZATION": [7.0], "CURRENCYID": ["SUR"]}, index=idx))
    assert aum_mod.aum("FND", "2025-01-01") == (7.0, "2025-01-10", "FNDA", "RUB")

    def no_rate(*a):
        raise LookupError("нет курса")

    _inav(monkeypatch, pd.DataFrame({"CAPITALIZATION": [7.0], "CURRENCYID": ["USD"]}, index=idx), no_rate)
    assert aum_mod.aum("FND", "2025-01-01") is None       # лучше без СЧА, чем в долларах
    _inav(monkeypatch, pd.DataFrame())
    assert aum_mod.aum("FND", "2025-01-01") is None


# ------------------------------------------------------------------ TWR
@pytest.mark.parametrize("commission", [0.0, 0.001])
def test_twr_ignores_contributions(commission):
    idx = pd.date_range("2020-01-31", periods=36, freq="ME")
    px = pd.DataFrame({"A": 100 * 1.01 ** np.arange(36)}, index=idx)
    cfg = dict(weights={"A": 1.0}, initial=1000.0, rebalance="none", commission=commission)
    plain = run_backtest(px, BacktestConfig(**cfg))
    paid = run_backtest(px, BacktestConfig(**cfg, contribution=500.0, contribution_freq="M"))
    assert paid.final_value > plain.final_value * 5
    pd.testing.assert_series_equal(plain.twr, plain.equity.rename("twr"))
    if commission:  # комиссия со взноса уменьшает TWR, но не раздувает его
        assert (paid.twr <= plain.twr + 1e-9).all() and paid.twr.iloc[-1] == pytest.approx(plain.twr.iloc[-1], rel=0.01)
        return
    np.testing.assert_allclose(paid.twr.values, 1000 * 1.01 ** np.arange(36), rtol=1e-12)
    assert m.cagr(paid.twr) == pytest.approx(m.cagr(plain.equity), rel=1e-12)
    assert m.max_drawdown(paid.twr) == pytest.approx(0, abs=1e-12)


def test_twr_hand_example_with_fall():
    # 1000 ₽ по 100; взносы по 100 ₽ 31.01 (цена 100) и 29.02 (цена 50), в последний день ряда взноса нет
    idx = pd.to_datetime(["2020-01-31", "2020-02-29", "2020-03-31"])
    r = run_backtest(pd.DataFrame({"A": [100.0, 50.0, 50.0]}, index=idx),
                     BacktestConfig(weights={"A": 1.0}, initial=1000.0, rebalance="none",
                                    contribution=100.0, contribution_freq="M"))
    assert list(r.equity) == pytest.approx([1100.0, 650.0, 650.0])
    assert list(r.twr) == pytest.approx([1000.0, 500.0, 500.0])


# ------------------------------------------------------------------ сплиты
def _tx(*rows):
    return pd.DataFrame([dict(zip(["date", "type", "secid", "qty", "price", "amount", "fee"], r)) for r in rows])


def _splits(*rows):
    return pd.DataFrame([(pd.Timestamp(d), s, b, a) for d, s, b, a in rows], columns=["date", "secid", "before", "after"])


def test_apply_splits_trnfp():
    tx = _tx((pd.Timestamp("2024-01-10"), "BUY", "TRNFP", 2, 150000, 300000, 0),
             (pd.Timestamp("2024-02-21"), "BUY", "TRNFP", 10, 1500, 15000, 0),    # день сплита — уже новые бумаги
             (pd.Timestamp("2024-01-10"), "BUY", "SBER", 10, 300, 3000, 0))
    got = apply_splits(tx, _splits(("2024-02-21", "TRNFP", 1, 100)))
    assert list(got["qty"]) == [200, 10, 10]
    assert list(got["price"]) == [1500, 1500, 300]
    assert list(got["amount"]) == [300000, 15000, 3000]
    assert list(tx["qty"]) == [2, 10, 10]                    # исходные операции не меняются
    pos, cash = positions(got)
    trn = next(p for p in pos if p.secid == "TRNFP")
    assert (trn.qty, trn.invested, cash) == (210, 315000, -318000)


def test_apply_splits_chain_consolidation_and_empty():
    tx = _tx(("2020-01-01", "BUY", "X", 1000, 1.0, 1000, 0))
    got = apply_splits(tx, _splits(("2021-01-01", "X", 100, 1), ("2022-01-01", "X", 1, 5)))
    assert (got["qty"].iloc[0], got["price"].iloc[0]) == (50, 20)
    assert apply_splits(tx, _splits())["qty"].iloc[0] == 1000
    assert apply_splits(tx.iloc[0:0], _splits(("2021-01-01", "X", 1, 2))).empty


def test_ui_split_adjusted(monkeypatch):
    tx = _tx(("2020-01-01", "BUY", "X", 2, 100.0, 200, 0))
    table = _splits(("2021-01-01", "X", 1, 10), ("2999-01-01", "X", 1, 10))   # будущий сплит не применяется
    monkeypatch.setenv("IP_OFFLINE", "0")
    monkeypatch.setattr(common.iss, "splits", lambda: table)
    assert common.split_adjusted(tx)["qty"].iloc[0] == 20

    warned = []
    monkeypatch.setattr(common.st, "warning", warned.append)

    def boom():
        raise common.iss.ISSError("нет сети")

    monkeypatch.setattr(common.iss, "splits", boom)
    assert common.split_adjusted(tx)["qty"].iloc[0] == 2 and len(warned) == 1
    monkeypatch.setenv("IP_OFFLINE", "1")
    assert common.split_adjusted(tx) is tx and len(warned) == 1
