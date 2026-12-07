"""Саммерс, паритет риска, максимальная диверсификация, корреляции: ручные примеры и паритет Python/JS."""
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from core.analytics import frontier as F
from core.analytics import metrics as M

ROOT = Path(__file__).resolve().parent.parent
DATES = pd.date_range("2020-01-31", periods=5, freq="ME")
R = [0.03, -0.01, 0.02, 0.00]       # превышения над RM: +0.02, -0.02, 0, +0.02 -> 0.04 / 0.02 = 2
RM = [0.01, 0.01, 0.02, -0.02]
DIAG = [[0.01, 0.0], [0.0, 0.04]]   # σ = 0.1 и 0.2
# σ: 0.2, 0.1, 0.0001 (денежный рынок), 0.15; есть положительные и отрицательные связи
S = np.array([0.2, 0.1, 0.0001, 0.15])
CORR = np.array([[1, .5, 0, -.3], [.5, 1, .1, 0], [0, .1, 1, .05], [-.3, 0, .05, 1]])
COV = (CORR * np.outer(S, S)).tolist()


def _prices(**rets):
    return pd.DataFrame({k: 100 * np.cumprod([1, *(1 + np.array(v))]) for k, v in rets.items()}, index=DATES)


ZIG = [0.1, -0.1, 0.1, -0.1]
PRICES = _prices(A=ZIG, B=ZIG, C=[-x for x in ZIG], FLAT=[0, 0, 0, 0])


def _js(body: str, data):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node не найден в PATH")
    code = (f"import * as F from './web/lib/frontier.js'; import * as M from './web/lib/metrics.js';\n"
            f"const D = {json.dumps(data)};\nconsole.log(JSON.stringify({body}));")
    p = subprocess.run([node, "--input-type=module", "-e", code], cwd=ROOT, capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout)


def _frame(df):
    return {"dates": [str(d.date()) for d in df.index], "cols": {k: df[k].tolist() for k in df}}


def test_summers_manual_and_edges():
    r, rm = pd.Series(R, DATES[1:]), pd.Series(RM, DATES[1:])
    assert M.summers(r, rm) == pytest.approx(2.0)
    assert np.isnan(M.summers(r, r))                              # нет отставаний
    assert np.isnan(M.summers(r, pd.Series(dtype=float)))         # пустой ряд
    assert M.summers(r, rm.iloc[:2]) == pytest.approx(1.0)        # только общие даты
    prices = _prices(A=R)["A"]
    assert M.compute_all(prices, _prices(A=RM)["A"], 0.1, "M").summers == pytest.approx(2.0)   # rf не влияет
    assert np.isnan(M.compute_all(prices, None, 0, "M").summers)


def test_summers_js():
    d = [str(x.date()) for x in DATES]
    data = {"r": {"dates": d[1:], "values": R}, "m": {"dates": d[1:], "values": RM},
            "p": {"dates": d, "values": _prices(A=R)["A"].tolist()}}
    v, same, nob = _js("[M.summers(D.r, D.m), M.summers(D.r, D.r), M.computeAll(D.p, null, 0, 'M').summers]", data)
    assert v == pytest.approx(2.0) and same is None and nob is None


def test_contributions_ratio_and_two_asset_weights():
    assert F.risk_contributions([[0.04, 0], [0, 0.01]], [0.5, 0.5]) == pytest.approx([0.8, 0.2])
    assert F.diversification_ratio([[0.04, 0], [0, 0.01]], [0.5, 0.5]) == pytest.approx(0.15 / np.sqrt(0.0125))
    assert F.risk_parity(DIAG) == pytest.approx([2 / 3, 1 / 3])
    w = F.max_diversification(DIAG)
    assert w == pytest.approx([2 / 3, 1 / 3]) and F.diversification_ratio(DIAG, w) == pytest.approx(np.sqrt(2))
    assert F.risk_parity([[0.04]]) == pytest.approx([1.0]) and F.max_diversification([[0.04]]) == pytest.approx([1.0])


def test_near_zero_risk_asset_and_degenerate_cov():
    w = F.risk_parity(COV)
    assert w.sum() == pytest.approx(1) and (w > 0).all() and w[2] > 0.99
    assert F.risk_contributions(COV, w) == pytest.approx([0.25] * 4, abs=1e-8)
    md = F.max_diversification(COV)
    assert md.sum() == pytest.approx(1) and (md >= 0).all()
    best = F.diversification_ratio(COV, md)
    for q in np.random.default_rng(0).dirichlet(np.ones(4), 300) / S:
        assert F.diversification_ratio(COV, q / q.sum()) <= best + 1e-6
    for bad in ([[0.04, 0], [0, 0]], [[0.04, 0], [0, 1e-20]], [[0.04, np.nan], [np.nan, 0.01]]):
        for fn in (F.risk_parity, F.max_diversification):
            with pytest.raises(ValueError):
                fn(bad)
    with pytest.raises(ValueError):
        F.risk_parity([[0.01, -0.02], [-0.02, 0.04]])             # корреляция -1
    with pytest.raises(ValueError):
        F.risk_contributions([[0.04]], [0.0])
    assert np.isnan(F.diversification_ratio([[0.04]], [0.0]))


def test_correlations_manual_and_edges():
    c = F.correlations(PRICES)
    assert c["keys"] == ["A", "B", "C", "FLAT"] and c["nObs"] == 4
    assert (c["from"], c["to"]) == ("2020-01-31", "2020-05-31")
    m = np.array(c["matrix"])
    assert m[0, 1] == pytest.approx(1) and m[0, 2] == pytest.approx(-1) and np.isnan(m[0, 3]) and m[3, 3] == 1
    assert c["avg"] == pytest.approx(-1 / 3)                      # пары с FLAT не входят
    assert c["maxPair"]["value"] == pytest.approx(1) and c["minPair"]["value"] == pytest.approx(-1)
    gap = PRICES[["A", "B"]].copy()
    gap.iloc[2, 1] = np.nan                                       # пропуск протягивается вперёд
    assert F.correlations(gap)["nObs"] == 4
    for bad in (PRICES[["A"]], PRICES[["A", "B"]].iloc[:3], PRICES[["A", "B"]].iloc[:0], PRICES[["FLAT", "A"]]):
        with pytest.raises(ValueError):
            F.correlations(bad)


def test_correlations_constant_growth_is_not_a_number():
    """Постоянная доходность (дисперсия — только шум округления): корреляция не определена, как σ ≈ 0 в _vols."""
    df = _prices(A=ZIG, B=[0.05, -0.02, 0.01, 0.03], G=[0.01] * 4)
    assert np.isnan(F.correlations(df)["matrix"][0][2])
    assert _js("F.correlations(D).matrix[0][2]", _frame(df)) is None


def test_portfolio_point_js():
    p = _js("F.portfolioPoint([0.5, 0.5], {mu: [0.1, 0.2], cov: [[0.04, 0], [0, 0.01]], rf: 0.05})", None)
    vol = np.sqrt(0.0125)
    assert (p["ret"], p["vol"], p["sharpe"]) == pytest.approx((0.15, vol, 0.1 / vol))


def test_parity_python_js():
    frame = _prices(A=[0.04, -0.02, 0.05, 0.01], B=[0.01, 0.03, -0.04, 0.02], C=[-0.01, 0.02, 0.0, 0.03],
                    FLAT=[0, 0, 0, 0])
    frame.iloc[2, 1] = np.nan
    js = _js("(() => { const rp = F.riskParity(D.cov), md = F.maxDiversification(D.cov);"
             " return {rp, md, rc: F.riskContributions(D.cov, md), dr: F.diversificationRatio(D.cov, rp),"
             " c: F.correlations({dates: D.frame.dates, cols: Object.fromEntries(Object.entries(D.frame.cols)"
             ".map(([k, v]) => [k, v.map((x) => x ?? NaN)]))})}; })()",
             {"cov": COV, "frame": _frame(frame.astype(object).where(frame.notna(), None))})
    assert js["rp"] == pytest.approx(F.risk_parity(COV).tolist(), abs=1e-9)
    md = F.max_diversification(COV)
    assert js["md"] == pytest.approx(md.tolist(), abs=1e-4)
    assert js["rc"] == pytest.approx(F.risk_contributions(COV, md).tolist(), abs=1e-3)
    assert js["dr"] == pytest.approx(F.diversification_ratio(COV, F.risk_parity(COV)))
    py, c = F.correlations(frame), js["c"]
    assert [c[k] for k in ("keys", "nObs", "from", "to")] == [py[k] for k in ("keys", "nObs", "from", "to")]
    assert np.array(c["matrix"], dtype=float) == pytest.approx(np.array(py["matrix"]), nan_ok=True)
    assert c["avg"] == pytest.approx(py["avg"])
    for k in ("minPair", "maxPair"):
        assert (c[k]["a"], c[k]["b"]) == (py[k]["a"], py[k]["b"]) and c[k]["value"] == pytest.approx(py[k]["value"])


def test_summers_ignores_rounding_noise():
    """Портфель, равный бенчмарку с точностью до округления, не получает «отставание от самого себя»."""
    idx = pd.date_range("2024-01-31", periods=4, freq="ME")
    b = pd.Series([0.01, -0.02, 0.03, 0.0], index=idx)
    assert np.isnan(M.summers(b + pd.Series([1e-15, -1e-15, 1e-15, -1e-15], index=idx), b))
