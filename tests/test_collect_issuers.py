"""Эмитенты (web/CONTRACT.md, «Эмитенты: отчётность МСФО из ГИР БО»): чистые функции scripts/collect_issuers.py,
issuer_metrics / ltm из core/analytics/metrics.py и паритет с issuerMetrics / ltm в web/lib/metrics.js.
Без сети и ключа модели: только разбор готового ответа модели."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from core.analytics.metrics import issuer_metrics, ltm
from scripts import collect_issuers as ci

ROOT = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------- мелкие функции
def test_unit_mult_and_period_key():
    assert [ci.unit_mult(u) for u in ("тыс. руб.", "млн руб.", "млрд", "руб", "Тыс", "usd", None)] == \
        [1e-3, 1.0, 1e3, 1e-6, 1e-3, None, None]
    assert ci.period_key("2025-12-31", 12) == "2025"
    assert ci.period_key("2026-06-30", 6) == "2026-H1"
    assert ci.period_key("2025-09-30", 9) == "2025-9M"
    assert ci.period_key("2026-03-31", 3) == "2026-Q1"
    assert ci.period_key("2025-06-30", 12) is None   # нестандартный финансовый год
    assert ci.period_key("не дата", 12) is None
    assert ci.months_of("2026-H1") == 6 and ci.months_of("2025") == 12


def test_eps_tol_parse_llm_json_and_helpers():
    assert ci.eps_tol(100) == pytest.approx(5.0)
    assert ci.eps_tol(0.1) == 0.011   # копейка: EPS округлена в отчёте
    assert ci.parse_llm_json('Ответ:\n```json\n{"unit": "млн", "columns": []}\n```') == {"unit": "млн", "columns": []}
    assert ci.parse_llm_json("нет json") is None
    assert ci.parse_llm_json("{битый") is None
    assert ci.parse_llm_json("") is None
    assert ci.pages_with_margin([3, 5, 99, "x"], 10) == [1, 2, 3, 4, 5]   # 1-based → 0-based ±1, чужие отброшены
    closes = [("2025-12-29", 10.0), ("2025-12-30", 11.0), ("2026-01-05", 12.0)]
    assert ci.price_on(closes, "2025-12-31") == 11.0
    assert ci.price_on(closes, "2025-01-01") is None
    assert ci.quote_name(' ПАО "МТС" ') == "ПАО «МТС»"


class _Page:
    def __init__(self, text):
        self.text = text

    def get_text(self):
        return self.text


def test_find_form_pages_by_text_layer():
    nums = " 1234567890" * 15
    doc = [_Page("СОДЕРЖАНИЕ отчёт о финансовом положении" + nums), _Page("Заключение аудитора"),
           _Page("Консолидированный отчёт о финансовом положении" + nums),
           _Page("Консолидированный отчёт о прибыли или убытке" + nums),
           _Page("Консолидированный отчёт о движении денежных средств" + nums),
           _Page("Примечания к консолидированной финансовой отчётности" + nums), _Page("x"), _Page("y")]
    assert ci.find_form_pages(doc) == [1, 2, 3, 4, 5]
    assert ci.find_form_pages(doc[:3]) is None   # нет ОПиУ и ДДС — спросить модель


# ---------------------------------------------------------------- normalize_column
COL = {"revenue": "1 000 000", "operating_profit": "(5 000)", "net_income_total": 120000, "net_income_parent": 100000,
       "net_income_parent_continuing": None, "total_assets": 900000, "capex": -2000, "depreciation": "(7 000)",
       "dividends_paid": -50000, "debt_long": 3000, "debt_short": 1000, "lease_long": 500, "lease_short": None,
       "lease_payments": -300, "lease_interest_paid": -100, "eps_basic": 10, "shares_weighted": 10}


def test_normalize_intangibles_sum_of_goodwill_and_other():
    v = ci.normalize_column({"goodwill": 30, "intangibles_other": 12.5}, "млн", "шт")
    assert v["intangibles"] == 42.5
    assert ci.normalize_column({"goodwill": 30}, "млн", "шт")["intangibles"] == 30
    assert ci.normalize_column({}, "млн", "шт")["intangibles"] is None


def test_normalize_units_signs_sums():
    v = ci.normalize_column(COL, "тыс. руб.", "млн")
    assert v["revenue"] == 1000.0                     # тыс → млн
    assert v["operating_profit"] == -5.0              # скобки — минус
    assert v["capex"] == 2.0 and v["depreciation"] == 7.0 and v["dividends_paid"] == 50.0   # потоки — положительные
    assert v["debt"] == 4.0                           # долг. + кратк.
    assert v["lease"] == 0.5                          # нет краткосрочной — ноль
    assert v["lease_payments"] == 0.4                 # основная сумма + проценты
    assert v["net_income_parent_continuing"] == 100.0  # нет прекращённой деятельности
    assert v["eps_basic"] == 10 and v["shares_mln"] == 10 and v["shares_derived"] is False
    assert set(ci.VALUE_FIELDS) <= set(v)
    m = ci.normalize_column(COL, "млрд", "млн")
    assert m["revenue"] == 1e9
    assert ci.normalize_column(COL, "попугаи", "млн")["revenue"] is None   # неизвестная единица


def test_normalize_lease_without_interest_and_shares_units():
    v = ci.normalize_column({"lease_payments": 300, "shares_weighted": 2_000}, "млн", "тыс")
    assert v["lease_payments"] == 300.0                       # процентов отдельно нет — только основная сумма
    assert v["shares_mln"] == 2.0 and v["shares_derived"] is False


def test_normalize_shares_in_pieces():
    # shares_unit «шт» (в промпте: "шт|тыс|млн") → 1e-6; без ЧП и EPS вывести число акций нечем
    v = ci.normalize_column({"shares_weighted": 2_000_000}, "млн", "шт")
    assert v["shares_mln"] == 2.0


def test_normalize_shares_replaced_by_eps_when_model_gave_ordinary_only():
    # ЧП 100 млн, EPS 10 руб. → 10 млн акций; модель дала 9,3 млн (только обыкновенные, как Татнефть): 7 % — пересчёт
    v = ci.normalize_column(dict(COL, shares_weighted=9.3), "тыс", "млн")
    assert v["shares_mln"] == pytest.approx(10.0) and v["shares_derived"] is True
    # расхождение 25 % (100/8 = 12,5 против 10) — ошибка извлечения: число остаётся, период уходит на проверку
    v = ci.normalize_column(dict(COL, shares_weighted=8), "тыс", "млн")
    assert v["shares_mln"] == 8 and v["shares_derived"] is False
    assert any("прибыль на акцию" in i for i in ci.check_values(v))
    # в пределах допуска — число акций модели остаётся
    v = ci.normalize_column(dict(COL, shares_weighted=10.3), "тыс", "млн")
    assert v["shares_mln"] == 10.3 and v["shares_derived"] is False
    # акций нет — ЧП / EPS
    v = ci.normalize_column(dict(COL, shares_weighted=None), "тыс", "млн")
    assert v["shares_mln"] == pytest.approx(10.0) and v["shares_derived"] is True
    # убыток при положительной EPS (перепутанные знаки) — акций не выдумываем
    v = ci.normalize_column(dict(COL, shares_weighted=None, net_income_parent=-100000), "тыс", "млн")
    assert v["shares_mln"] is None and v["shares_derived"] is False


# ---------------------------------------------------------------- check_values
def test_check_values_balance_and_continuing_eps():
    assert ci.check_values({"total_assets": 100, "total_liabilities": 60, "equity_total": 40}) == []
    iss = ci.check_values({"total_assets": 100, "total_liabilities": 60, "equity_total": 39})
    assert len(iss) == 1 and iss[0].startswith("баланс не сходится")
    v = {"net_income_parent_continuing": 100, "shares_mln": 10, "_eps_continuing": 5}
    iss = ci.check_values(v)
    assert len(iss) == 1 and "продолжающейся" in iss[0]
    assert ci.check_values(dict(v, _eps_continuing=10)) == []
    # через normalize_column: EPS продолжающейся отличается от итоговой и не сходится с прибылью продолж. / акции
    col = dict(COL, net_income_parent_continuing=100000, eps_basic_continuing=7)
    assert any("продолжающейся" in s for s in ci.check_values(ci.normalize_column(col, "тыс", "млн")))


# ---------------------------------------------------------------- report_periods / merge_periods
def test_failed_report_is_retried_only_after_a_week():
    import datetime as dt
    it = {}
    assert not ci.recently_failed(it, 5)
    ci.mark_failed(it, 5)
    assert ci.recently_failed(it, 5) and not ci.recently_failed(it, 6)
    it["failed"]["5"] = (dt.date.today() - dt.timedelta(days=ci.FAIL_RETRY_DAYS)).isoformat()
    assert not ci.recently_failed(it, 5)


def test_adjust_splits_picks_factor_closest_to_iss_issue():
    per = lambda end, sh, eps: {"end": end, "status": "ok", "issues": [], "values": {"shares_mln": sh, "eps_basic": eps}}  # noqa: E731
    it = {"periods": [per("2025-12-31", 257.0, 688.0), per("2025-06-30", 2553.0, 29.6), per("2026-06-30", 2560.0, 32.4)]}
    ci.adjust_splits(it, [("2026-04-17", 1, 10)], 2682.7)
    a, b, c = it["periods"]
    assert a["values"] == {"shares_mln": 2570.0, "eps_basic": 68.8}          # старые акции → ×10
    assert b["values"] == {"shares_mln": 2553.0, "eps_basic": 29.6}          # уже в новых — не трогаем
    assert c["values"]["shares_mln"] == 2560.0                              # после сплита
    ci.adjust_splits(it, [("2026-04-17", 1, 10)], 2682.7)
    assert a["values"]["shares_mln"] == 2570.0                              # идемпотентно


def test_check_shares_confirms_eps_by_issue_size():
    mk = lambda sh, eps, ni: {"status": "review", "issues": ["прибыль на акцию не сходится: x"],   # noqa: E731
                              "values": {"shares_mln": sh, "eps_basic": eps, "net_income_parent": ni, "shares_derived": False}}
    it = {"periods": [mk(1700.0, 29.0, 49000.0),      # прибыль / EPS = 1690 при выпуске 1998 → 0,85: EPS отчёта верен
                      mk(40000.0, 0.06, 2290.0),      # EPS в тысячах: 2290 / 0,06 = 38 167 → ×1000 = 38,2 млн ≈ выпуск 40
                      mk(100.0, 5.0, 900.0)]}         # 900 / 5 = 180 при выпуске 1998 → 0,09: не подтверждается
    ci.check_shares(it, 1998.0)
    a, b, c = it["periods"]
    assert a["status"] == "ok" and a["values"]["shares_derived"] and a["values"]["shares_mln"] == pytest.approx(49000 / 29)
    assert c["status"] == "review"
    ci.check_shares({"periods": [b]}, 40.0)
    assert b["status"] == "ok" and b["values"]["eps_basic"] == pytest.approx(60.0)


def test_check_shares_against_iss_issue_size():
    per = lambda sh, eps: {"status": "ok", "issues": [], "values": {"shares_mln": sh, "eps_basic": eps}}  # noqa: E731
    it = {"periods": [per(40475.65, 0.0566), per(100.0, 10.0), per(500.0, 2.0), per(10.0, 100.0), per(None, None)]}
    ci.check_shares(it, 40.444)
    a, b, c, d, e = it["periods"]
    assert a["values"] == {"shares_mln": 40.47565, "eps_basic": 56.6} and a["status"] == "ok"   # ×1000 в единицах
    assert b["status"] == "review" and "ISS" in b["issues"][0]                                   # 2,5× выпуска
    ci.check_shares(it, 40.444)
    assert len(b["issues"]) == 1                                                                  # без дублей
    assert c["status"] == "review" and d["status"] == "ok" and e["status"] == "ok"
    ci.check_shares(it, None)


def _col(flow_end, balance_end, months, **kw):
    base = {"flow_end": flow_end, "flow_months": months, "balance_end": balance_end, "revenue": 500, "operating_profit": 50,
            "net_income_parent": 20, "total_assets": 1000, "total_liabilities": 600, "equity_total": 400,
            "debt_long": 100, "debt_short": 0, "lease_long": 10, "lease_short": 0, "eps_basic": 2, "shares_weighted": 10}
    return base | kw


def _h1_report(prior_assets=1000, currency="RUB"):
    x = {"unit": "млн", "currency": currency, "shares_unit": "млн",
         "columns": [_col("2026-06-30", "2026-06-30", 6),
                     _col("2025-06-30", "2025-12-31", 6, revenue=400, total_assets=prior_assets,
                          total_liabilities=prior_assets - 400)]}
    return ci.report_periods(x, "2026-H1", 77)


def test_report_periods_interim_comparative_is_flows_only():
    cur, cmp_ = _h1_report()
    assert (cur["period"], cur["status"], cur["from"], cur["report_id"], cur["months"]) == ("2026-H1", "ok", "2026-H1", 77, 6)
    assert cur["values"]["total_assets"] == 1000 and cur["_prior_balance"]["end"] == "2025-12-31"
    assert (cmp_["period"], cmp_["from"], cmp_["status"]) == ("2025-H1", "2026-H1", "ok")
    assert cmp_["values"]["revenue"] == 400                     # потоки сравнительного периода
    for k in ci.BALANCE_FIELDS:
        assert cmp_["values"][k] is None, k                     # баланс на 31.12 в H1 прошлого года не идёт
    assert "_eps_continuing" not in cur["values"]


def test_report_periods_currency_and_unknown_period():
    cur, _ = _h1_report(currency="XYZ")
    assert cur["status"] == "review" and any("XYZ" in s for s in cur["issues"])
    x = {"unit": "млн", "currency": "RUB", "columns": [_col("2026-05-31", "2026-05-31", 5)]}
    (p,) = ci.report_periods(x, "2026-H1", 1)
    assert p["status"] == "review" and p["period"] == "2026-H1" and p["values"]["revenue"] is None


def _annual(year, assets, from_=None, status="ok"):
    return {"period": str(year), "end": f"{year}-12-31", "months": 12, "report_id": 1, "from": from_ or str(year),
            "status": status, "issues": [], "values": {"total_assets": assets}}


def test_merge_own_report_beats_comparative_and_check3_ok():
    own_h1_2025 = {"period": "2025-H1", "end": "2025-06-30", "months": 6, "report_id": 5, "from": "2025-H1",
                   "status": "ok", "issues": [], "values": {"revenue": 410}}
    out = ci.merge_periods([_annual(2025, 1000), own_h1_2025], _h1_report(prior_assets=1004))   # 0,4 % ≤ 0,5 %
    assert [p["period"] for p in out] == ["2025-H1", "2025", "2026-H1"]
    by = {p["period"]: p for p in out}
    assert by["2025-H1"]["from"] == "2025-H1" and by["2025-H1"]["values"]["revenue"] == 410   # свой отчёт важнее
    assert by["2026-H1"]["status"] == "ok"
    assert all("_prior_balance" not in p for p in out)        # в файл не попадает


def test_merge_check3_assets_mismatch_goes_to_review():
    out = ci.merge_periods([_annual(2025, 1000)], _h1_report(prior_assets=1010))   # 1 % > 0,5 %
    h1 = next(p for p in out if p["period"] == "2026-H1")
    assert h1["status"] == "review" and any("2025-12-31" in s for s in h1["issues"])
    # сравнительная колонка (2025-H1) — единственный источник периода, остаётся
    assert next(p for p in out if p["period"] == "2025-H1")["from"] == "2026-H1"


def test_merge_comparative_does_not_replace_own_even_if_newer():
    own = _annual(2024, 900)
    cmp_ = _annual(2024, 950, from_="2025")
    assert ci.merge_periods([own], [cmp_])[0]["values"]["total_assets"] == 900


# ---------------------------------------------------------------- issuer_metrics / ltm (ручной пример)
V = {"revenue": 1000, "operating_profit": 200, "net_income_total": 130, "net_income_parent": 120,
     "net_income_parent_continuing": 100, "total_assets": 2000, "equity_total": 600, "equity_parent": 500,
     "cash": 50, "debt": 450, "lease": 300, "lease_payments": 40, "cfo": 250, "capex": 110, "depreciation": 90,
     "dividends_paid": 60, "eps_basic": 12, "shares_mln": 10}
EXPECTED = {"eps": 10.0, "market_cap": 1000.0, "pe": 10.0, "pb": 2.0, "ps": 1.0,
            "net_debt": 400.0,             # 450 − 50, аренда 300 не входит
            "ev": 1500.0,                  # 1000 + 400 + доля меньшинства 100
            "ebitda": 250.0,               # 200 + 90 − 40
            "ev_ebitda": 6.0, "nd_ebitda": 1.6,
            "fcf": 100.0,                  # 250 − 110 − 40
            "fcf_yield": 0.1, "payback_years": 10.0, "roe": 0.2, "roa": 0.055,
            "roic": 150 / 1050, "ebitda_margin": 0.25, "operating_margin": 0.2, "net_margin": 0.11,
            "debt_equity": 0.75, "payout": 0.6}


def test_issuer_metrics_hand_example():
    m = issuer_metrics(V, 100)
    assert set(m) == set(EXPECTED)
    for k, x in EXPECTED.items():
        assert m[k] == pytest.approx(x), k


def test_issuer_metrics_pb_without_intangibles_and_goodwill():
    m = issuer_metrics(dict(V, intangibles=100), 100)
    assert m["pb"] == pytest.approx(1000 / 400) and m["roe"] == pytest.approx(0.2)   # ROE — по полному капиталу
    assert issuer_metrics(dict(V, intangibles=500), 100)["pb"] is None               # материальный капитал ≤ 0


def test_issuer_metrics_nonpositive_denominators_and_missing():
    m = issuer_metrics(dict(V, net_income_parent_continuing=-5, equity_parent=0, operating_profit=-60,
                            cfo=100), 100)
    assert m["pe"] is None and m["pb"] is None and m["roe"] is None and m["payout"] is None
    assert m["ebitda"] == -10 and m["ev_ebitda"] is None and m["nd_ebitda"] is None
    assert m["fcf"] == -50 and m["payback_years"] is None and m["fcf_yield"] == pytest.approx(-0.05)
    n = issuer_metrics(V, None)
    assert n["market_cap"] is None and n["pe"] is None and n["ev"] is None and n["roe"] == pytest.approx(0.2)
    assert all(x is None for x in issuer_metrics({}, None).values())


def test_issuer_metrics_preferred_shares_at_own_price():
    # 10 млн акций, из них 2 млн префов по 50 руб.: MCap = 100 × 8 + 50 × 2 = 900, а не 1000
    m = issuer_metrics(V, 100, {"shares_mln": 2, "price": 50})
    assert m["market_cap"] == pytest.approx(900.0) and m["pe"] == pytest.approx(9.0)   # P/E — капитализация с префами / прибыль
    assert issuer_metrics(V, 100, {"shares_mln": 2, "price": None})["market_cap"] == pytest.approx(1000.0)


def test_ltm_flows_from_three_periods_balance_from_current():
    fy = {"revenue": 1000, "cfo": 200, "eps_basic": 10, "total_assets": 1}
    cur = {"revenue": 600, "cfo": 120, "total_assets": 2500, "shares_mln": 11, "eps_basic": 6}
    prev = {"revenue": 500, "cfo": None}
    r = ltm(fy, cur, prev)
    assert r["revenue"] == 1100 and r["cfo"] is None and r["capex"] is None
    assert r["total_assets"] == 2500 and r["shares_mln"] == 11 and r["eps_basic"] is None


# ---------------------------------------------------------------- паритет Python ≡ JS
CASES = [(V, 100, None), (dict(V, intangibles=100), 100, None), (V, None, None), (V, 100, {"shares_mln": 2, "price": 50}), (dict(V, net_income_parent_continuing=-5, equity_parent=0, operating_profit=-60), 100, None),
         ({"revenue": 10, "debt": 5}, 3.5, None), ({}, None, None)]
LTM_CASES = [({"revenue": 1000, "cfo": 200, "eps_basic": 10}, {"revenue": 600, "cfo": 120, "total_assets": 9, "shares_mln": 11},
              {"revenue": 500, "cfo": None}), (V, V, V)]

JS = """
import { issuerMetrics, ltm } from './web/lib/metrics.js';
import fs from 'node:fs';
const { cases, ltmCases } = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify({ m: cases.map(([v, p, pr]) => issuerMetrics(v, p, pr)),
  l: ltmCases.map(([a, b, c]) => ltm(a, b, c)) }));
"""


def _close(a, b):
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_close(a[k], b[k]) for k in a)
    if isinstance(a, (int, float)) and not isinstance(a, bool) and isinstance(b, (int, float)):
        return b == pytest.approx(a, rel=1e-12, abs=1e-12)
    return a == b


def test_issuer_metrics_and_ltm_python_equals_js():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node не найден в PATH")
    payload = json.dumps({"cases": CASES, "ltmCases": LTM_CASES})
    proc = subprocess.run([node, "--input-type=module", "-e", JS], input=payload, capture_output=True,
                          text=True, encoding="utf-8", cwd=ROOT, timeout=60)
    assert proc.returncode == 0, proc.stderr
    js = json.loads(proc.stdout)
    for (v, p, pr), got in zip(CASES, js["m"]):
        assert _close(issuer_metrics(v, p, pr), got), (v, p, got)
    for (a, b, c), got in zip(LTM_CASES, js["l"]):
        assert _close(ltm(a, b, c), got), got


def test_currency_converted_to_rub(monkeypatch):
    """USD-отчёт: баланс по курсу на дату, потоки и EPS по среднему; период не уходит на проверку из-за валюты."""
    monkeypatch.setattr(ci, "fx_rates", lambda code, start, end, bal: (80.0, 100.0))
    col = {"flow_end": "2025-12-31", "flow_months": 12, "balance_end": "2025-12-31", "revenue": 10, "net_income_parent": 2,
           "eps_basic": 0.5, "shares_weighted": 4, "total_assets": 30, "total_liabilities": 10, "equity_total": 20,
           "equity_parent": 20}
    x = {"unit": "млн", "currency": "USD", "shares_unit": "млн", "columns": [col]}
    p = ci.report_periods(x, "2025", "r")[0]
    assert p["status"] == "ok" and p["fx"] == {"currency": "USD", "avg": 80.0, "end": 100.0}
    assert p["values"]["revenue"] == 800 and p["values"]["total_assets"] == 3000 and p["values"]["eps_basic"] == 40.0
    assert p["values"]["shares_mln"] == 4


def test_fix_stored_currency(monkeypatch):
    monkeypatch.setattr(ci, "fx_rates", lambda code, start, end, bal: (90.0, 100.0))
    v = {k: None for k in ci.VALUE_FIELDS} | {"revenue": 10, "total_assets": 5, "shares_derived": False}
    it = {"periods": [{"period": "2024", "end": "2024-12-31", "months": 12, "status": "review", "values": v,
                       "issues": ["валюта отчёта USD, не RUB"]}]}
    assert ci.fix_stored_currency(it) == 1
    p = it["periods"][0]
    assert p["status"] == "ok" and p["values"]["revenue"] == 900 and p["values"]["total_assets"] == 500


def test_merge_prefers_ok_over_own_review():
    own = {"period": "2024", "from": "2024", "status": "review", "end": "2024-12-31", "months": 12, "values": {}, "issues": ["x"]}
    cmp_ = {"period": "2024", "from": "2025", "status": "ok", "end": "2024-12-31", "months": 12, "values": {}, "issues": []}
    assert ci.merge_periods([own], [cmp_])[0]["status"] == "ok"


def test_merge_prefers_ifrs_over_cbr_rsbu():
    cbr = {**_annual(2024, 1000), "report_id": "cbr:1:2024-12-31", "status": "ok"}
    ifrs = {**_annual(2024, 900), "report_id": "ir:abc", "status": "review"}
    assert ci.merge_periods([cbr], [ifrs])[0]["report_id"] == "ir:abc"


def test_verified_period_survives_merge_and_shares_check():
    ver = {**_annual(2024, 1000), "verified": "сверено по PDF", "status": "ok", "issues": []}
    ver["values"]["shares_mln"] = 1.0
    new = {**_annual(2024, 900), "status": "ok", "issues": []}
    assert ci.merge_periods([ver], [new])[0].get("verified")
    it = {"periods": [ver]}
    ci.check_shares(it, 1000.0)   # 1 / 1000 вне окна — без verified ушло бы в review или в ×1000
    assert it["periods"][0]["values"]["shares_mln"] == 1.0 and it["periods"][0]["status"] == "ok"


def test_prices_glued_across_renamed_ticker(monkeypatch):
    from core.data import iss
    ser = {"NEW": [("2024-07-24", 200.0), ("2024-12-31", 210.0)], "OLD": [("2023-12-29", 100.0), ("2024-06-14", 150.0)]}
    monkeypatch.setattr(ci, "iss_closes", lambda t, s: ser[t])
    monkeypatch.setattr(ci, "iss_issue_size", lambda t: None)
    monkeypatch.setattr(iss, "_all_splits", lambda: __import__("pandas").DataFrame({"secid": [], "date": [], "before": [], "after": []}))
    it = {"ticker": "NEW", "prev_tickers": ["OLD"], "periods": [{"end": "2023-12-31", "values": {}}, {"end": "2024-12-31", "values": {}}]}
    ci.update_prices(it)
    assert it["prices"] == {"2023-12-31": 100.0, "2024-12-31": 210.0} and it["last_price"] == 210.0


def test_paid_llm_off_without_explicit_flag(monkeypatch):
    """Платная модель Yandex: ключ один не включает её (деньги не списываются в расписании), нужен FINSERV_ALLOW_PAID_LLM=1."""
    from scripts import collect_issuers as ci
    monkeypatch.setenv("YC_LLM_API_KEY", "k")
    monkeypatch.delenv("FINSERV_ALLOW_PAID_LLM", raising=False)
    assert not ci.paid_llm_enabled()
    with pytest.raises(RuntimeError):
        ci.llm([])
    monkeypatch.setenv("FINSERV_ALLOW_PAID_LLM", "1")
    assert ci.paid_llm_enabled()


def test_drop_bank_fields_only_for_banks():
    v = {"revenue": 5, "operating_profit": 4, "debt": 3, "capex": 2, "net_income_total": 1}
    d = {"4401116480": {"periods": [{"values": dict(v)}]}, "1": {"periods": [{"values": dict(v)}]}}
    ci.drop_bank_fields(d)
    assert d["4401116480"]["periods"][0]["values"] == {"net_income_total": 1} and d["1"]["periods"][0]["values"] == v
    ins = {"7725497022": {"periods": [{"values": dict(v, depreciation=1)}]}}   # страховщик: выручка (премии) остаётся
    ci.drop_bank_fields(ins)
    assert ins["7725497022"]["periods"][0]["values"] == {"revenue": 5, "debt": 3, "capex": 2, "net_income_total": 1}


def test_check_shares_skips_issuer_with_only_preferred_listed():
    """ОМЗ: в ISS только выпуск префов, акций в отчёте в ~1000 раз больше — это не ошибка единиц."""
    it = {"pref_only": True, "periods": [_annual(2024, 1000)]}
    before = dict(it["periods"][0]["values"], shares_mln=1784.0)
    it["periods"][0]["values"] = dict(before)
    ci.check_shares(it, 1.784)
    assert it["periods"][0]["values"] == before and it["periods"][0]["status"] == "ok"


def test_pref_only_not_sticky(monkeypatch, tmp_path):
    """Сбой ISS на обыкновенной акции не превращает эмитента в «только префы», а найденная обыкновенная снимает пометку."""
    monkeypatch.setattr(ci, "gir_org", lambda inn: {"id": 1, "hasKfo": True, "shortName": "А"})
    monkeypatch.setattr(ci, "gir_reports", lambda org: [])
    run = lambda issuers, **g: ci.collect_one("1", {"tickers": ["AAAAP"], "main": None, "sector": None, "title": "А", **g},  # noqa: E731
                                              issuers, False, False, 0.0, tmp_path)
    d = {"1": {"periods": [_annual(2024, 1000)], "ticker": "AAAA", "tickers": ["AAAA", "AAAAP"], "pref": {"ticker": "AAAAP"}}}
    run(d, pref="AAAAP")
    assert "pref_only" not in d["1"] and d["1"]["pref"]["ticker"] == "AAAAP"
    d = {"1": {"periods": [_annual(2024, 1000)], "ticker": "AAAAP", "tickers": ["AAAAP"], "pref_only": True}}
    run(d, pref="AAAAP")
    assert d["1"]["pref_only"] is True
    run(d, main="AAAA", pref="AAAAP", tickers=["AAAA", "AAAAP"])
    assert "pref_only" not in d["1"] and d["1"]["ticker"] == "AAAA"
