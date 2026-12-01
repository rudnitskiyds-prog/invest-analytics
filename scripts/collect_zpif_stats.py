"""Цены и коэффициенты биржевых ЗПИФ (и прочих ПИФ из витрины ЦБ с торгами на бирже) -> public/data/zpif_stats.json.

Фонды — из public/data/cbr_funds.json (тип «Закрытый»/«Интервальный»/«Открытый», есть ISIN), которых
ещё нет в symbol_stats.json. Бумага ищется в ISS по ISIN (iss/securities?q=ISIN), торгуемая
(is_traded = 1) — берутся месячные свечи основного режима за 10 лет. Коэффициенты — те же функции,
что у рейтинга (core/analytics/ranking.symbol_metrics), но от 12 месяцев истории (у рейтинга — от 36),
поэтому в рейтинг (score) эти фонды не входят.
Запуск: python -m scripts.collect_zpif_stats (нужна сеть; ISS_CA_BUNDLE — как у остальных сборщиков).
"""
from __future__ import annotations

import datetime as dt
import json
import math
import os
import sys
from pathlib import Path

import pandas as pd

from core.analytics import ranking
from core.data import iss

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
MIN_MONTHS = 12
YEARS = 10


def _load(name):
    p = DATA / f"{name}.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def _rf_series() -> pd.Series:
    rows = _load("risk_free").get("data") or []
    s = pd.Series({pd.Timestamp(d): float(v) for d, v in rows if d and v is not None}, dtype=float)
    return s[s > 0].sort_index()


def find(isin: str):
    """-> (secid, board) торгуемой бумаги или None."""
    df = iss.block(iss.get_json("/securities", {"q": isin, "iss.only": "securities"}), "securities")
    if df.empty:
        return None
    df = df[(df["isin"] == isin) & (df["is_traded"] == 1)]
    if df.empty:
        return None
    r = df.iloc[0]
    return r["secid"], r["primary_boardid"]


def main() -> int:
    stats = (_load("symbol_stats").get("items") or {})
    cbr = _load("cbr_funds").get("funds") or []
    rf_rate = _rf_series()
    till = dt.date.today().replace(day=1) - dt.timedelta(days=1)
    start = (pd.Timestamp(till) - pd.DateOffset(years=YEARS)).date().isoformat()
    out, n_seen = {}, 0
    for c in cbr:
        isin = c.get("isin")
        if not isin or c.get("type") == "Биржевой" or c.get("status") != "Сформирован" or isin in stats:
            continue
        n_seen += 1
        try:
            f = find(isin)
            if not f:
                continue
            secid, board = f
            # до июня 2026 г. паи ПИФ торговались в режимах TQIF/TQQI (квал.) — склеиваем с текущим
            s = iss.monthly_closes(secid, start, till.isoformat(), board=board,
                                   legacy_boards=tuple(b for b in ("TQIF", "TQQI") if b != board)).dropna()
        except Exception as e:  # сеть/ISS: один фонд не роняет сборку
            print(f"  пропуск {isin}: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr)
            continue
        if len(s) - 1 < MIN_MONTHS:
            continue
        rf = ranking.mean_rate(rf_rate, s.index[0], s.index[-1]) if len(rf_rate) else float("nan")
        rf = rf if math.isfinite(rf) else 0.0
        met = ranking.symbol_metrics(s, rf)
        out[isin] = {"secid": secid, "board": board, "rf": round(rf, 6),
                     **{k: (round(v, 6) if isinstance(v, float) and math.isfinite(v) else None)
                        for k, v in met.items() if k in ("cagr", "volatility", "max_drawdown", "sharpe", "sortino", "months")}}
    if not out:
        print("ОШИБКА: не найдено ни одного торгуемого ПИФ — файл не меняем", file=sys.stderr)
        return 1
    tmp = DATA / "zpif_stats.tmp"
    tmp.write_text(json.dumps({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                               "source": "ISS Мосбиржи (расчёт FinServ), месячные цены",
                               "min_months": MIN_MONTHS, "items": out}, ensure_ascii=False, separators=(",", ":")),
                   encoding="utf-8")
    os.replace(tmp, DATA / "zpif_stats.json")
    print(f"ПИФ без рейтинга: проверено {n_seen}, с торгами и историей ≥ {MIN_MONTHS} мес.: {len(out)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
