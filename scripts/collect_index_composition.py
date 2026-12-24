"""Сборщик public/data/index_composition.json: состав индексов Мосбиржи, вклад акций, изменения состава.

Источник — /iss/statistics/engines/stock/markets/index/analytics (веса, ff/w), дневные свечи и история
индексов ISS; расчёт — core/analytics/index_composition.py. Любой сбой — прежний файл не трогается.
Запуск: python -m scripts.collect_index_composition (нужна сеть, ~5–10 минут).
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd

from core.analytics import index_composition as calc
from core.config import TTL_MARKET
from core.data import iss

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
ANALYTICS = "/statistics/engines/stock/markets/index/analytics"
MAX_OTHER = 0.002  # 0,2 п.п.; обычно не больше 0,01 п.п.
INDICES = {
    "IMOEX": ("equity", "Индекс МосБиржи"),
    "MOEXBC": ("equity", "Индекс голубых фишек"),
    "MOEXEU": ("equity", "Индекс электроэнергетики"),
    "RGBITR": ("bond", "Индекс гособлигаций RGBI TR"),
    "RUGBITR1Y": ("bond", "Гособлигации до 1 года"),
    "RUGBITR5+": ("bond", "Гособлигации свыше 5 лет"),
    "RUGBITR10Y": ("bond", "Гособлигации свыше 10 лет"),
    "RUCBTRNS": ("bond", "Индекс корпоративных облигаций"),
    "MOEXOG": ("equity", "Индекс нефти и газа"),
    "MOEXMM": ("equity", "Индекс металлов и добычи"),
    "MOEXFN": ("equity", "Индекс финансов"),
    "MOEXCN": ("equity", "Индекс потребительского сектора"),
    "MOEXCH": ("equity", "Индекс химии и нефтехимии"),
    "MOEXIT": ("equity", "Индекс информационных технологий"),
    "MOEXRE": ("equity", "Индекс строительных компаний"),
    "MOEXTN": ("equity", "Индекс транспорта"),
}
OPTIONAL = {"MOEXOG", "MOEXMM", "MOEXFN", "MOEXCN", "MOEXCH", "MOEXIT", "MOEXRE", "MOEXTN"}   # отраслевые: сбой одного не роняет остальные
ALIASES = {"MCFTR": "IMOEX", "MEBCTR": "MOEXBC", "MEEUTR": "MOEXEU", "CORP_CHAIN": "RUCBTRNS"}
NO_PERIODS = {"RUCBTRNS"}       # сотни выпусков: свечи по каждому не качаем
YEARS = 2                       # глубина изменений состава
SAMPLE = 20                     # шаг опроса состава облигационных индексов, торговых дней
WORKERS = 6                     # запросы по бумагам параллельно: по одному через iss-proxy не укладываемся в 40 минут
# С этого дня индексы акций учитывают вечернюю сессию (и дневные свечи с ними сходятся), раньше — только основную.
# Определено по данным: other по дням равен нулю по обе стороны только с этой границей.
EVENING_FROM = pd.Timestamp("2026-09-28")


def pmap(fn, items) -> list:
    """fn по items в WORKERS потоков, порядок сохраняется, первая ошибка пробрасывается."""
    with ThreadPoolExecutor(WORKERS) as pool:
        return list(pool.map(fn, items))


def num(x, digits=6):
    return None if x is None or pd.isna(x) else round(float(x), digits)


def equity_frames(code: str, start: str, end: str):
    """Дневные веса и коэффициенты бумаг индекса: {поле: матрица даты×тикеры}, названия."""
    t = iss.block(iss.get_json(f"{ANALYTICS}/{code}/tickers", ttl=TTL_MARKET), "tickers")
    rows = pmap(lambda s: iss._paged(f"{ANALYTICS}/{code}/tickers/{s}", {"from": start, "till": end}, "ticker",
                                     TTL_MARKET), t.loc[t["till"] >= start, "ticker"])
    df = pd.concat([r for r in rows if not r.empty], ignore_index=True)
    df = df[df["weight"] > 0].assign(date=lambda d: pd.to_datetime(d["tradedate"])).sort_values("date")
    names = dict(zip(df["ticker"], df["shortnames"]))
    frames = {f: df.pivot_table(index="date", columns="ticker", values=f, aggfunc="last")
              for f in ("weight", "ff_factor", "w_factor", "cap_index")}
    frames["weight"] = frames["weight"] / 100
    return frames, names


def bond_weights(code: str, dates: pd.DatetimeIndex):
    """Веса на опорные даты: каждые SAMPLE дней, а где состав отличается — делим пополам до соседних дней,
    чтобы получить точную дату изменения. ponytail: выпуск, вошедший и вышедший внутри одного шага, не виден."""
    names, got = {}, {}

    def snap(i):
        if i not in got:
            df = iss._paged(f"{ANALYTICS}/{code}", {"date": dates[i].date().isoformat(), "limit": 100},
                            "analytics", TTL_MARKET)
            if df.empty:
                raise iss.ISSError(f"{code}: нет состава на {dates[i].date()}")
            names.update(zip(df["ticker"], df["shortnames"]))
            got[i] = df.set_index("ticker")["weight"] / 100
        return got[i]

    def split(a, b):
        if b - a > 1 and set(snap(a).index) != set(snap(b).index):
            m = (a + b) // 2
            split(a, m)
            split(m, b)

    grid = [*range(0, len(dates) - 1, SAMPLE), len(dates) - 1]
    for a, b in zip(grid, grid[1:]):
        snap(a), snap(b)
        split(a, b)
    order = sorted(got)
    return pd.DataFrame([got[i] for i in order], index=dates[order]), names


def closes(secids, board: str, market: str, start: str, end: str) -> pd.DataFrame:
    out = {}
    secids = list(secids)
    for s, c in zip(secids, pmap(lambda s: iss.candles(s, start, end, "D", "stock", market, board), secids)):
        if c.empty:
            print(f"  нет свечей: {s}", file=sys.stderr)
            continue
        c = c["close"].astype(float)
        out[s] = c[c > 0]
    return pd.DataFrame(out).sort_index()


def main_session(prices: pd.DataFrame, start: str) -> pd.DataFrame:
    """Цены акций до EVENING_FROM -> цены основной сессии: свеча × LEGALCLOSEPRICE/CLOSE того же дня
    (отношение не зависит от сплитов)."""
    till = (EVENING_FROM - pd.Timedelta(days=1)).date().isoformat()
    if start > till:
        return prices
    out = prices.copy()
    for s, h in zip(out.columns, pmap(lambda s: iss.history(s, start, till, "stock", "shares", "TQBR"), out.columns)):
        if not h.empty:
            k = (pd.to_numeric(h["LEGALCLOSEPRICE"]) / pd.to_numeric(h["CLOSE"])).where(lambda x: x > 0)
            out[s] = out[s] * k.reindex(out.index).fillna(1.0)
    return out


def build(code: str, today: dt.date) -> dict:
    kind, name = INDICES[code]
    start = (pd.Timestamp(today) - pd.DateOffset(years=YEARS, days=20)).date().isoformat()
    index = iss.index_history(code, start, today.isoformat())
    latest = iss.block(iss.get_json(f"{ANALYTICS}/{code}", {"limit": 1}, ttl=TTL_MARKET), "analytics")
    as_of = min(pd.Timestamp(latest["tradedate"].iloc[0]), index.index[-1])
    index = index[:as_of]
    equity = kind == "equity"

    if equity:
        f, names = equity_frames(code, start, as_of.date().isoformat())
        weights = f["weight"].reindex(index.index)
        ff, w, cap = (f[k].reindex(index=index.index, columns=weights.columns) for k in
                      ("ff_factor", "w_factor", "cap_index"))
        missing = weights.index[weights.isna().all(axis=1)]
        if len(missing):
            print(f"  {code}: нет весов за {len(missing)} дн.", file=sys.stderr)
            keep = weights.index.difference(missing)
            weights, ff, w, cap = (x.loc[keep] for x in (weights, ff, w, cap))
        member = weights.notna()
    else:
        weights, names = bond_weights(code, index.index)
        ff = w = None
        member = weights.notna().reindex(index.index).ffill().astype(bool)

    now = weights.loc[as_of].dropna().sort_values(ascending=False)
    if not 0.98 < now.sum() < 1.02:
        raise ValueError(f"{code}: сумма весов на {as_of.date()} = {now.sum():.4f}")
    members = [{"secid": s, "name": names[s], "weight": num(v),
                "ff": num(ff.at[as_of, s], 7) if equity else None,
                "w": num(w.at[as_of, s], 7) if equity else None,
                "cap_index": num(cap.at[as_of, s], 0) if equity else None} for s, v in now.items()]

    periods = {}
    if code not in NO_PERIODS:
        year_start = calc.period_start(index.index, "1Y")
        held = list(member.columns[member.loc[year_start:].any()])
        since = (year_start - pd.Timedelta(days=30)).date().isoformat()
        prices = closes(held, "TQBR" if equity else "TQOB", "shares" if equity else "bonds", since,
                        as_of.date().isoformat())
        if equity:
            prices = main_session(prices, since)
        daily = calc.daily_contributions(weights, prices) if equity else None
        for p in calc.PERIODS:
            frm = calc.period_start(index.index, p)
            if frm is None:
                continue
            days = member.loc[member.index > frm].sum()
            if equity:
                total, other, contrib = calc.contributions(daily, index, frm)
                if abs(other) > MAX_OTHER:   # вклады не сходятся с индексом: неучтённый сплит, нет цен и т. п.
                    raise ValueError(f"{code} {p}: расхождение вкладов с индексом {other * 100:.2f} п.п.")
            else:
                total, other, contrib = float(index.iloc[-1] / index[frm] - 1), None, None
            rows = [{"secid": s, "name": names[s],
                     "ret": num(calc.price_return(prices[s], frm, as_of)) if s in prices else None,
                     "contrib": num(contrib[s]) if equity else None,
                     "days": int(days[s]), "in_index_now": s in now.index} for s in days.index[days > 0]]
            key = "contrib" if equity else "ret"
            rows.sort(key=lambda r: (r[key] is None, -(r[key] or 0)))
            periods[p] = {"from": frm.date().isoformat(), "to": as_of.date().isoformat(),
                          "index_ret": num(total), "other": num(other), "rows": rows}

    changes = [{"date": c["date"].date().isoformat(),
                "added": [{"secid": s, "name": names[s], "weight": num(v)} for s, v in c["added"]],
                "removed": [{"secid": s, "name": names[s]} for s in c["removed"]],
                "factors": [{"secid": s, "name": names[s], "ff_from": num(a, 7), "ff_to": num(b, 7),
                             "w_from": num(x, 7), "w_to": num(y, 7)} for s, a, b, x, y in c["factors"]]}
               for c in calc.composition_changes(weights, ff, w, since=as_of - pd.DateOffset(years=YEARS))]
    return {"kind": kind, "name": name, "as_of": as_of.date().isoformat(), "members": members,
            "periods": periods, "changes": changes}


def main() -> int:
    today = dt.date.today()
    indices = {}
    try:
        for code in INDICES:
            try:
                d = indices[code] = build(code, today)
            except Exception as e:  # noqa: BLE001
                if code not in OPTIONAL:
                    raise
                print(f"{code}: пропущен — {type(e).__name__}: {e}", file=sys.stderr)
                continue
            other = {p: v["other"] for p, v in d["periods"].items() if v["other"] is not None}
            print(f"{code}: {d['as_of']}, бумаг {len(d['members'])}, изменений {len(d['changes'])}, other {other}",
                  flush=True)
    except Exception as e:  # noqa: BLE001
        print(f"Состав индексов не собран, прежний файл не тронут: {e}", file=sys.stderr)
        return 1
    path = DATA / "index_composition.json"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                               "source": "ISS Мосбиржи (расчёт FinServ)", "aliases": ALIASES, "indices": indices},
                              ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    os.replace(tmp, path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
