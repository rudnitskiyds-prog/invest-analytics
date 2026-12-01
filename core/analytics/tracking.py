"""Tracking Difference (TD) и Tracking Error (TE) индексных фондов относительно индекса.

Методика — как в расчётной книге проекта (лист «SBMX vs MCFTR» / «ИТОГ»), стандартные определения:
  * доходности считаются по ОБЩИМ датам фонда и индекса (к предыдущей общей дате);
  * TD = доходность фонда - доходность индекса; годовая — через (1+r)^(1/years)-1,
    years = YEARFRAC(старт, конец) по базису 30/360 US (умолчание Excel);
  * TD net = TD годовая + комиссия (TER) — «сколько отставание, если убрать комиссию»;
  * TE = STDEV.S(разность дневных доходностей) * sqrt(252); СКО — так же; R2 = RSQ;
  * «характерная» доходность — наклон регрессии ln(цены) по времени (годы), exp(наклон)-1: меньше
    зависит от выбора дат начала и конца; характерное отклонение = характерная фонда - индекса;
  * сбои iNAV: пара дней с противоположными всплесками разности, которые взаимно гасятся, —
    цена фонда в первый из дней считается ошибкой публикации и исключается (clean_glitches).
Все доли — в долях (0.0117 = 1,17 %). Без Streamlit.
"""
from __future__ import annotations

import math
from typing import Optional

import numpy as np
import pandas as pd

TRADING_DAYS = 252  # торговых дней в году (стандартная аннуализация)
PERIODS = ("1M", "3M", "6M", "1Y", "all")
_MONTHS = {"1M": 1, "3M": 3, "6M": 6, "1Y": 12}


def yearfrac_30_360(d1, d2) -> float:
    """YEARFRAC(d1, d2) с базисом 0 (US/NASD 30/360), как в Excel по умолчанию."""
    a, b = pd.Timestamp(d1), pd.Timestamp(d2)
    day1, day2 = a.day, b.day
    if day1 == 31 or (a.month == 2 and a.is_month_end):
        day1 = 30
    if day2 == 31 and day1 >= 30:
        day2 = 30
    days = (b.year - a.year) * 360 + (b.month - a.month) * 30 + (day2 - day1)
    return days / 360.0


def common_prices(fund_close: pd.Series, index_close: pd.Series) -> pd.DataFrame:
    """Цены фонда и индекса на общих датах: колонки fund, index."""
    df = pd.concat({"fund": fund_close, "index": index_close}, axis=1, join="inner").dropna()
    df = df[~df.index.duplicated(keep="last")].sort_index()
    return df[(df > 0).all(axis=1)]


def period_window(prices: pd.DataFrame, period: str) -> pd.DataFrame:
    """Окно периода назад от последней общей даты (1M = 1 календарный месяц и т.д.); "all" — всё."""
    if period == "all" or prices.empty:
        return prices
    start = prices.index[-1] - pd.DateOffset(months=_MONTHS[period])
    return prices[prices.index >= start]


def clean_glitches(fund_close: pd.Series, index_close: pd.Series, thr: float = 0.01) -> tuple[pd.Series, list[str]]:
    """Убрать из ряда фонда дни-сбои публикации iNAV: разность дневных доходностей d_t и d_{t+1}
    противоположного знака, обе по модулю > thr и почти гасят друг друга (|d_t + d_{t+1}| < 0,25·min).
    Возвращает (очищенный ряд фонда, исключённые даты 'YYYY-MM-DD')."""
    p = common_prices(fund_close, index_close)
    if len(p) < 4:
        return fund_close, []
    r = p.pct_change()
    d = (r["fund"] - r["index"]).to_numpy()
    bad, i = [], 1
    while i < len(d) - 1:
        a, b = d[i], d[i + 1]
        if abs(a) > thr and abs(b) > thr and a * b < 0 and abs(a + b) < 0.25 * min(abs(a), abs(b)):
            bad.append(p.index[i])
            i += 2
        else:
            i += 1
    return fund_close.drop(bad, errors="ignore"), [x.strftime("%Y-%m-%d") for x in bad]


def characteristic(prices: pd.Series) -> float:
    """Характерная годовая доходность: exp(наклон МНК ln(цены) по годам) - 1."""
    t = (prices.index - prices.index[0]).days / 365.25
    if len(prices) < 3 or t[-1] <= 0:
        return float("nan")
    return float(math.exp(np.polyfit(np.asarray(t, float), np.log(prices.to_numpy(float)), 1)[0]) - 1)


def _ann(total: float, years: float) -> float:
    return (1 + total) ** (1 / years) - 1 if years > 0 else float("nan")


def tracking_stats(prices: pd.DataFrame, commission: Optional[float] = None) -> Optional[dict]:
    """Показатели по уже обрезанному окну (колонки fund, index). None, если меньше 3 точек."""
    if len(prices) < 3:
        return None
    r = prices.pct_change().dropna()
    years = yearfrac_30_360(prices.index[0], prices.index[-1])
    f_tot = prices["fund"].iloc[-1] / prices["fund"].iloc[0] - 1
    i_tot = prices["index"].iloc[-1] / prices["index"].iloc[0] - 1
    f_ann, i_ann = _ann(f_tot, years), _ann(i_tot, years)
    td = f_ann - i_ann
    k = math.sqrt(TRADING_DAYS)
    corr = r["fund"].corr(r["index"])
    fc, ic = characteristic(prices["fund"]), characteristic(prices["index"])
    return {
        "fund_char_ann": fc, "index_char_ann": ic, "td_char_ann": fc - ic,
        "fund_ret": float(f_tot), "index_ret": float(i_tot),
        "fund_ret_ann": float(f_ann), "index_ret_ann": float(i_ann),
        "td_total": float(f_tot - i_tot), "td_ann": float(td),
        "td_net_ann": None if commission is None else float(td + commission),
        "te_ann": float((r["fund"] - r["index"]).std(ddof=1) * k),
        "sd_fund": float(r["fund"].std(ddof=1) * k), "sd_index": float(r["index"].std(ddof=1) * k),
        "r2": float(corr ** 2) if pd.notna(corr) else None,
        "n_obs": int(len(r)), "years": float(years),
    }


def tracking_report(fund_close: pd.Series, index_close: pd.Series,
                    commission: Optional[float] = None) -> dict:
    """{"1M": {...}, "3M": ..., "6M": ..., "1Y": ..., "all": ...} — tracking_stats по каждому периоду
    (период без данных — None). commission — доля (0.0095), None -> td_net_ann = None."""
    p = common_prices(fund_close, index_close)
    if len(p) < 3:
        return {k: None for k in PERIODS}
    return {k: tracking_stats(period_window(p, k), commission) for k in PERIODS}


def daily_series(fund_close: pd.Series, index_close: pd.Series, period: str = "1Y") -> dict:
    """Ряды для графика: даты, NAV фонда и индекса (база 100), разность дневных доходностей (td_daily).
    td_daily[0] = 0 (базовая дата). Округление — до 4 знаков."""
    w = period_window(common_prices(fund_close, index_close), period)
    if w.empty:
        return {"dates": [], "fund_nav100": [], "index_nav100": [], "td_daily": [], "fund_price": [], "index_level": []}
    nav = w / w.iloc[0] * 100
    r = w.pct_change().fillna(0)
    return {"dates": [d.strftime("%Y-%m-%d") for d in w.index],
            "fund_nav100": nav["fund"].round(4).tolist(), "index_nav100": nav["index"].round(4).tolist(),
            "td_daily": (r["fund"] - r["index"]).round(4).tolist(),
            # исходные значения для графика с двумя шкалами: расчётная цена пая (₽) и уровень индекса (пункты)
            "fund_price": w["fund"].round(4).tolist(), "index_level": w["index"].round(2).tolist()}
