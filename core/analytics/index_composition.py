"""
Состав индекса Мосбиржи: вклад бумаг в движение ценового индекса и изменения состава.

Все ряды — на торговые дни индекса (DatetimeIndex), веса и доходности — доли. Матрицы: строки — даты,
столбцы — тикеры, NaN в весах — бумаги в этот день в индексе нет.
"""
from __future__ import annotations

import pandas as pd

PERIODS = {"1D": None, "1W": pd.DateOffset(weeks=1), "1M": pd.DateOffset(months=1), "3M": pd.DateOffset(months=3),
           "6M": pd.DateOffset(months=6), "YTD": "ytd", "1Y": pd.DateOffset(years=1)}
STALE_DAYS = 10     # последняя цена старше этого до конца периода — изменения цены за период нет


def period_start(dates: pd.DatetimeIndex, period: str):
    """Начальный торговый день периода (его значение — база), None — истории не хватает."""
    off = PERIODS[period]
    if off is None:
        return dates[-2] if len(dates) > 1 else None
    end = dates[-1]
    target = pd.Timestamp(end.year - 1, 12, 31) if isinstance(off, str) else end - off
    before = dates[dates <= target]
    return before[-1] if len(before) else None


def price_return(close: pd.Series, start, end):
    """close_end / close_start − 1 по последним известным ценам; None — нет цены на начало или торги прекратились."""
    close = close.dropna()
    a, b = close[:start], close[:end]
    if a.empty or b.empty or any((d - s.index[-1]).days > STALE_DAYS for d, s in ((start, a), (end, b))):
        return None
    return float(b.iloc[-1] / a.iloc[-1] - 1)


def daily_contributions(weights: pd.DataFrame, prices: pd.DataFrame) -> pd.DataFrame:
    """Дневной вклад бумаги wprev_i·r_i (стандартная атрибуция по весам на начало дня).

    weights — биржевые веса на конец дня t; prices — цены закрытия (скорректированные на сплиты).
    Вес на начало дня восстанавливается из веса на конец: wprev_i ∝ w_t,i / (1 + r_t,i), сумма по бумагам
    дня t равна 1 — так состав дня ребалансировки применяется к доходности этого же дня."""
    close = prices.reindex(prices.index.union(weights.index)).ffill()
    r = close.reindex(weights.index).pct_change(fill_method=None).reindex(columns=weights.columns).fillna(0.0)
    wprev = weights / (1 + r)
    return wprev.div(wprev.sum(axis=1), axis=0) * r


def contributions(daily: pd.DataFrame, index: pd.Series, start) -> tuple[float, float, pd.Series]:
    """(index_ret, other, contrib) за (start, конец index]: contrib_i = Σ_t вклад_i,t · I_{t−1}/I_0
    (связывание дневных вкладов по уровню индекса, сумма по бумагам и other даёт доходность индекса)."""
    link = (index.shift(1) / index[start]).loc[index.index > start]
    contrib = daily.reindex(link.index).mul(link, axis=0).sum()
    total = float(index.iloc[-1] / index[start] - 1)
    return total, total - float(contrib.sum()), contrib


def composition_changes(weights: pd.DataFrame, ff: pd.DataFrame | None = None, w: pd.DataFrame | None = None,
                        since=None) -> list[dict]:
    """Изменения состава (и коэффициентов ff/w) между соседними строками, от новых к старым.
    Элемент: {"date", "added": [(secid, вес)], "removed": [secid], "factors": [(secid, ff0, ff1, w0, w1)]}."""
    out = []
    for i in range(1, len(weights)):
        date = weights.index[i]
        if since is not None and date < since:
            continue
        prev, cur = weights.iloc[i - 1].dropna(), weights.iloc[i].dropna()
        added = [(s, float(cur[s])) for s in cur.index.difference(prev.index)]
        removed = list(prev.index.difference(cur.index))
        factors = []
        if ff is not None:
            for s in cur.index.intersection(prev.index):
                a, b, c, d = ff[s].iloc[i - 1], ff[s].iloc[i], w[s].iloc[i - 1], w[s].iloc[i]
                if abs(b - a) > 1e-7 or abs(d - c) > 1e-7:
                    factors.append((s, float(a), float(b), float(c), float(d)))
        if added or removed or factors:
            out.append({"date": date, "added": added, "removed": removed, "factors": factors})
    return out[::-1]


if __name__ == "__main__":      # самопроверка: другой состав в день ребалансировки, вклады сходятся с индексом
    d = pd.date_range("2026-01-05", periods=3)
    p = pd.DataFrame({"A": [10, 11, 11], "B": [10, 10, 10], "C": [5, 5, 6]}, index=d, dtype=float)
    # день 2: A и B поровну -> индекс +5 %; день 3: B заменена на C (поровну) -> индекс +10 %
    wt = pd.DataFrame({"A": [.5, .55 / 1.05, .5 / 1.1], "B": [.5, .5 / 1.05, None], "C": [None, None, .6 / 1.1]},
                      index=d)
    total, other, c = contributions(daily_contributions(wt, p), pd.Series([100, 105, 115.5], index=d), d[0])
    assert abs(total - .155) < 1e-12 and abs(other) < 1e-12 and abs(c["C"] - .105) < 1e-12
    assert composition_changes(wt)[0]["removed"] == ["B"]
    print("ok")
