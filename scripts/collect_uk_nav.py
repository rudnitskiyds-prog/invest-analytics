"""Стоимость пая и СЧА ПИФ без биржевых данных — с сайтов УК -> public/data/uk_nav.json.

Фонды — из public/data/cbr_funds.json (тип не «Биржевой», статус «Сформирован», есть ISIN), УК — из
реестра core/data/uk_nav.PARSERS. Ряды сливаются с прошлым файлом (у Т-Капитала и ДОХОДЪ сайт отдаёт
только последние значения — история копится по дням), хранятся последние YEARS лет, по одной точке
на месяц (последняя в месяце) плюс последняя дата. Коэффициенты — core/analytics/ranking.symbol_metrics
по месячным ценам завершённых месяцев, от MIN_MONTHS месяцев; безрисковая ставка — как в
scripts/collect_zpif_stats.py (risk_free.json, ranking.mean_rate).
У фондов с выплатой дохода коэффициенты не считаются (null): пай падает на сумму выплаты.
Сбой одной УК не роняет остальные; если не получено ни одного фонда — файл не меняется.
Запуск: python -m scripts.collect_uk_nav (нужна сеть).
"""
from __future__ import annotations

import datetime as dt
import json
import math
import os
import sys

import pandas as pd

from core.analytics import ranking
from core.data import uk_nav
from scripts.collect_zpif_stats import DATA, MIN_MONTHS, _load, _rf_series

YEARS = 3
METRICS = ("cagr", "volatility", "max_drawdown", "sharpe", "sortino", "months")
RETURN_METRICS = METRICS[:-1]  # считаются по паю без выплат — для фондов с выплатой дохода искажены


def pays_income(fund: dict) -> bool:
    return bool(fund.get("income_payout")) or "с выплат" in str(fund.get("name") or "").lower()


def thin(nav: dict, years: int = YEARS) -> list[list]:
    """{date: цена} -> [[date, цена], ...]: последние years лет, последняя точка каждого месяца + последняя дата."""
    s = pd.Series({pd.Timestamp(d): float(v) for d, v in nav.items() if v and float(v) > 0}).sort_index()
    if s.empty:
        return []
    s = s[s.index > s.index[-1] - pd.DateOffset(years=years)]
    keep = s.groupby(s.index.to_period("M")).tail(1)
    return [[d.strftime("%Y-%m-%d"), round(v, 6)] for d, v in keep.items()]


def metrics(rows: list[list], rf_rate: pd.Series) -> dict:
    """Коэффициенты по месячным ценам завершённых месяцев; меньше MIN_MONTHS доходностей — {}."""
    if not rows:
        return {}
    s = pd.Series({pd.Timestamp(d): v for d, v in rows}).sort_index()
    month_end = pd.Timestamp(dt.date.today().replace(day=1)) - pd.Timedelta(days=1)
    s = s[s.index <= month_end]
    s = s.groupby(s.index.to_period("M")).last()
    s.index = s.index.to_timestamp("M")
    if len(s) - 1 < MIN_MONTHS:
        return {}
    rf = ranking.mean_rate(rf_rate, s.index[0], s.index[-1]) if len(rf_rate) else float("nan")
    rf = rf if math.isfinite(rf) else 0.0
    met = ranking.symbol_metrics(s, rf)
    return {"rf": round(rf, 6), **{k: met.get(k) for k in METRICS}}


def main() -> int:
    cbr = [f for f in (_load("cbr_funds").get("funds") or [])
           if f.get("isin") and f.get("type") != "Биржевой" and f.get("status") == "Сформирован"]
    prev = _load("uk_nav").get("funds") or {}
    rf_rate = _rf_series()
    out, failed = {}, dict(uk_nav.FAILED_KNOWN)
    for uk, parse in uk_nav.PARSERS.items():
        funds = [f for f in cbr if f["uk"] == uk]
        try:
            got = parse(funds)
            for isin, r in got.items():
                nav = {d: v for d, v in (prev.get(isin) or {}).get("nav", [])}
                nav.update(r["nav"])
                rows = thin(nav)
                if not rows:
                    continue
                out[isin] = {"uk": uk, "source_url": r["source_url"], "nav_date": rows[-1][0],
                             "aum_rub": round(r["aum_rub"], 2) if r.get("aum_rub") else None,
                             "nav": rows, **metrics(rows, rf_rate)}
                if pays_income(next((f for f in funds if f["isin"] == isin), {})):
                    out[isin].update(dict.fromkeys(RETURN_METRICS))
        except Exception as e:  # сайт УК: одна УК не роняет сборку
            failed[uk] = f"{type(e).__name__}: {str(e)[:160]}"
            print(f"  {uk}: {failed[uk]}", file=sys.stderr)
            continue
        if not got:
            failed[uk] = "на сайте не найдено ни одного фонда из cbr_funds.json"
        print(f"{uk}: фондов {len(got)} из {len(funds)}")
    if not out:
        print("ОШИБКА: не получено ни одного фонда — файл не меняем", file=sys.stderr)
        return 1
    tmp = DATA / "uk_nav.tmp"
    tmp.write_text(json.dumps({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                               "source": "Сайты управляющих компаний (раскрытие информации)",
                               "min_months": MIN_MONTHS, "funds": out, "failed": failed},
                              ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, DATA / "uk_nav.json")
    print(f"Итого фондов: {len(out)}; не подключены: {', '.join(failed) or '—'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
