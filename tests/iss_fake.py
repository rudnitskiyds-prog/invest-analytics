"""Поддельный ISS Мосбиржи для смоук-тестов веб-версии (tests/test_web_smoke.py): ответ по URL.

Только синтетика (детерминированные ряды по crc32 тикера) — реальные котировки в репозиторий не кладём
(инвариант 4 CLAUDE.md). Формат блоков — как у ISS: {"columns": [...], "data": [[...], ...]}.
"""
from __future__ import annotations

import datetime as dt
import re
import zlib
from functools import lru_cache
from urllib.parse import parse_qs, unquote, urlparse

import numpy as np
import pandas as pd

TODAY = dt.date.today()
LAST_DAY = pd.Timestamp(TODAY) - pd.tseries.offsets.BDay(1)        # последняя торговая дата истории

# secid -> описание бумаги
SECURITIES = {
    "SBER": {"cls": "share", "engine": "stock", "market": "shares", "board": "TQBR", "start": "2014-01-06",
             "p0": 100.0, "mu": 0.0004, "sigma": 0.018, "name": "Сбербанк России ПАО ао", "short": "Сбербанк",
             "isin": "RU0009029540", "type": "common_share", "group": "stock_shares", "typename": "Акция обыкновенная",
             "sectype": "1", "issuer": "ПАО Сбербанк", "issuesize": 21586948000, "hist": [("EQBR", "1997-03-24", "2013-03-22")]},
    "LQDT": {"cls": "fund", "engine": "stock", "market": "shares", "board": "TQBR", "start": "2020-01-20",
             "board_from": "2026-06-10", "hist": [("TQTF", "2020-01-20", "2026-06-09")],
             "p0": 1.0, "mu": 0.0005, "sigma": 0.0004, "name": "БПИФ «Ликвидность»", "short": "LQDT",
             "isin": "RU000A1014L8", "type": "exchange_ppif", "group": "stock_ppif", "typename": "Пай биржевого ПИФа",
             "sectype": "J", "issuer": "ВИМ Инвестиции"},
    "SU26238RMFS4": {"cls": "bond", "engine": "stock", "market": "bonds", "board": "TQOB", "start": "2021-06-16",
                     "p0": 98.0, "mu": -0.0002, "sigma": 0.006, "name": "ОФЗ-ПД 26238 15/05/2041", "short": "ОФЗ 26238",
                     "isin": "RU000A1038V6", "type": "ofz_bond", "group": "stock_bonds", "typename": "ОФЗ",
                     "sectype": "3", "issuer": "Министерство финансов РФ"},
    "IMOEX": {"cls": "index", "engine": "stock", "market": "index", "board": "SNDX", "start": "2013-01-08",
              "p0": 1500.0, "mu": 0.0003, "sigma": 0.013, "name": "Индекс МосБиржи", "short": "IMOEX", "isin": None,
              "type": "stock_index", "group": "stock_index", "typename": "Индекс фондового рынка", "sectype": None},
}
SECURITIES["GOLD"] = {**SECURITIES["LQDT"], "name": "БПИФ «Золото»", "short": "GOLD",
                      "isin": None, "p0": 2.0, "sigma": 0.012}
INDEX_ONLY = {"MCFTR": (3000.0, 0.0005), "RGBITR": (400.0, 0.0003), "RUCBTRNS": (150.0, 0.0003),
              "MEBCTR": (2000.0, 0.0004), "IRDIVTR": (5000.0, 0.0005), "RUCBITR": (300.0, 0.0003),
              "RUGBITR10Y": (500.0, 0.0002),
              "RUSFARIND": (100.0, 0.0005)}      # «Постоянный портфель (Браун)» в сравнении со стратегиями («Мой портфель»)
for _k, (_p0, _mu) in INDEX_ONLY.items():
    SECURITIES[_k] = {"cls": "index", "engine": "stock", "market": "index", "board": "SNDX", "start": "2013-01-08",
                      "p0": _p0, "mu": _mu, "sigma": 0.01, "name": f"Индекс {_k}", "short": _k, "isin": None,
                      "type": "stock_index", "group": "stock_index", "typename": "Индекс", "sectype": None}

PAGE_CANDLES = 500
INDEX_CANDLES_FROM = "2018-01-03"     # с этой даты у индексов есть дневные свечи (candleborders)
PAGE_HISTORY = 100
HOURS = range(10, 19)                 # часовые свечи: 9 штук в торговый день
HOURLY_DAYS = 200                     # глубина часовой истории: 1800 свечей, 4 страницы


def block(columns, rows):
    return {"columns": list(columns), "data": [list(r) for r in rows]}


@lru_cache(maxsize=None)
def ohlc(secid: str) -> pd.DataFrame:
    """Дневные OHLC + объём: случайное блуждание, сид — crc32 тикера."""
    s = SECURITIES[secid]
    idx = pd.bdate_range(s["start"], LAST_DAY)
    rng = np.random.default_rng(zlib.crc32(secid.encode()))
    c = s["p0"] * np.cumprod(1 + rng.normal(s["mu"], s["sigma"], len(idx)))
    o = np.r_[s["p0"], c[:-1]] * (1 + rng.normal(0, s["sigma"] / 4, len(idx)))
    h = np.maximum(o, c) * (1 + np.abs(rng.normal(0, s["sigma"] / 3, len(idx))))
    lo = np.minimum(o, c) * (1 - np.abs(rng.normal(0, s["sigma"] / 3, len(idx))))
    v = rng.integers(1_000, 1_000_000, len(idx))
    return pd.DataFrame({"open": o, "high": h, "low": lo, "close": c, "volume": v}, index=idx).round(6)


def _window(df: pd.DataFrame, q: dict) -> pd.DataFrame:
    f, t = q.get("from"), q.get("till")
    if f:
        df = df[df.index >= pd.Timestamp(f)]
    if t:
        df = df[df.index <= pd.Timestamp(t)]
    return df


def _description(secid: str) -> dict:
    s = SECURITIES[secid]
    pairs = [("SECID", secid), ("NAME", s["name"]), ("SHORTNAME", s["short"]), ("ISIN", s["isin"]),
             ("TYPE", s["type"]), ("GROUP", s["group"]), ("TYPENAME", s["typename"])]
    if s["cls"] in ("share", "fund"):
        pairs += [("LISTLEVEL", "1"), ("FACEUNIT", "SUR"), ("ISSUEDATE", "2007-07-11")]
    if s["cls"] == "bond":
        pairs += [("FACEVALUE", "1000"), ("FACEUNIT", "SUR"), ("ISSUEDATE", "2021-06-16"), ("MATDATE", "2041-05-15"),
                  ("COUPONFREQUENCY", "2"), ("COUPONPERCENT", "7.1"), ("LISTLEVEL", "1")]
    return {"description": block(["name", "title", "value"], [(k, k, v) for k, v in pairs if v is not None])}


def _boards(secid: str) -> dict:
    s = SECURITIES[secid]
    rows = [(secid, s["board"], s["market"], s["engine"], 1,
             s.get("board_from", s["start"]), LAST_DAY.date().isoformat())]
    for b, start, end in s.get("hist", []):
        rows.append((secid, b, s["market"], s["engine"], 0, start, end))
    return {"boards": block(["secid", "boardid", "market", "engine", "is_primary", "history_from", "history_till"], rows)}


def _search(q: dict) -> dict:
    text = (q.get("q") or "").lower()
    cols = ["secid", "shortname", "name", "isin", "type", "group", "primary_boardid", "is_traded", "emitent_title"]
    rows = []
    for k, s in SECURITIES.items():
        if text and (text in k.lower() or text in s["name"].lower() or text in (s["short"] or "").lower()):
            rows.append((k, s["short"], s["name"], s["isin"], s["type"], s["group"], s["board"], 1, s.get("issuer")))
    return {"securities": block(cols, rows)}


def _snapshot(secid: str) -> dict:
    s = SECURITIES[secid]
    df = ohlc(secid)
    last, prev = float(df["close"].iloc[-1]), float(df["close"].iloc[-2])
    now = round(last * 1.004, 6)
    if s["cls"] == "index":
        return {"marketdata": block(["SECID", "CURRENTVALUE", "LASTCHANGE", "TRADEDATE", "CAPITALIZATION"],
                                    [(secid, now, round(now - last, 6), TODAY.isoformat(), 6.5e13)])}
    sec_cols = ["SECID", "PREVPRICE", "ISSUESIZE", "SECTYPE", "PREVDATE"]
    sec_row = [secid, last, s.get("issuesize"), s["sectype"], df.index[-1].date().isoformat()]
    md_cols = ["SECID", "LAST", "VALTODAY_RUR", "ISSUECAPITALIZATION", "TRADEDATE", "UPDATETIME"]
    md_row = [secid, now, 12_345_678_901.0, (now * s["issuesize"]) if s.get("issuesize") else None,
              TODAY.isoformat(), "18:39:59"]
    out = {}
    if s["cls"] == "bond":
        sec_cols += ["ACCRUEDINT", "COUPONVALUE", "NEXTCOUPON", "FACEVALUE"]
        sec_row += [12.5, 35.4, (TODAY + dt.timedelta(days=40)).isoformat(), 1000]
        md_cols += ["YIELD", "DURATION"]
        md_row += [14.25, 3650]
        out["marketdata_yields"] = block(["SECID", "EFFECTIVEYIELD", "DURATION"], [(secid, 14.6, 3650)])
    out["securities"] = block(sec_cols, [sec_row])
    out["marketdata"] = block(md_cols, [md_row])
    return out


_MARKET_CLS = {"shares": {"share", "fund"}, "index": {"index"}, "bonds": {"bond"}}


def _batch(market: str, q: dict) -> dict:
    """Снимок нескольких бумаг рынка: /engines/stock/markets/{market}/securities.json?securities=A,B
    (блоки securities и marketdata, столбцы — из *.columns; незнакомые бумаги ISS просто не возвращает)."""
    ids = [x for x in (q.get("securities") or "").upper().split(",")
           if x in SECURITIES and SECURITIES[x]["cls"] in _MARKET_CLS.get(market, ())]
    sec, md = [], []
    for k in ids:
        s, df = SECURITIES[k], ohlc(k)
        last = float(df["close"].iloc[-1])
        now = round(last * 1.004, 6)
        sec.append({"SECID": k, "BOARDID": s["board"], "PREVPRICE": last, "CURRENCYID": "SUR", "SHORTNAME": s["short"]})
        md.append({"SECID": k, "BOARDID": s["board"], "LAST": now, "LCURRENTPRICE": now, "CURRENTVALUE": now,
                   "LASTVALUE": last, "MARKETPRICE": now})
    out = {}
    for name, rows in (("securities", sec), ("marketdata", md)):
        cols = (q.get(f"{name}.columns") or ",".join(rows[0] if rows else ["SECID"])).split(",")
        out[name] = block(cols, [tuple(r.get(c) for c in cols) for r in rows])
    return out


LOT = {"SBER": 10}      # размер лота (у остальных — 1)


def _board_table(market: str, board: str, q: dict) -> dict:
    """Таблица режима: /engines/stock/markets/{shares|bonds}/boards/{BOARD}/securities.json
    ?iss.only=securities,marketdata[&securities=A,B][&securities.columns=…&marketdata.columns=…] — как у ISS:
    цены PREVPRICE (последнее закрытие) и LAST (на 0,4 % выше), бумаги других режимов не возвращаются."""
    want = [x for x in (q.get("securities") or "").upper().split(",") if x]
    ids = [k for k, s in SECURITIES.items()
           if s["board"] == board and s["cls"] in _MARKET_CLS.get(market, ()) and (not want or k in want)]
    sec, md = [], []
    for k in ids:
        s, df = SECURITIES[k], ohlc(k)
        last = float(df["close"].iloc[-1])
        sec.append({"SECID": k, "BOARDID": board, "SHORTNAME": s["short"], "LOTSIZE": LOT.get(k, 1), "PREVPRICE": last,
                    "CURRENCYID": "SUR", "FACEUNIT": "SUR", "FACEVALUE": 1000 if s["cls"] == "bond" else None,
                    "ACCRUEDINT": 12.5 if s["cls"] == "bond" else None})
        md.append({"SECID": k, "BOARDID": board, "LAST": round(last * 1.004, 6)})
    out = {}
    for name, rows in (("securities", sec), ("marketdata", md)):
        cols = (q.get(f"{name}.columns") or ",".join(rows[0] if rows else ["SECID"])).split(",")
        out[name] = block(cols, [tuple(r.get(c) for c in cols) for r in rows])
    return out


def _candles(secid: str, q: dict, board: str | None = None) -> dict:
    df = _window(ohlc(secid), q)
    if board and "board_from" in SECURITIES[secid]:
        bounds = next((r[-2:] for r in _boards(secid)["boards"]["data"] if r[1] == board), None)
        df = _window(df, dict(zip(("from", "till"), bounds))) if bounds else df.iloc[0:0]
    start = int(q.get("start") or 0)
    cols = ["open", "close", "high", "low", "value", "volume", "begin", "end"]
    if q.get("interval") == "60":      # свежие HOURLY_DAYS дней; iss.reverse — новые первыми
        rows = [row for d, r in df[df.index >= ohlc(secid).index[-HOURLY_DAYS]].iterrows() for row in hourly_rows(d, r.close)]
        if q.get("iss.reverse") == "true":
            rows.reverse()
        return {"candles": block(cols, rows[start:start + PAGE_CANDLES])}
    part = df.iloc[start:start + PAGE_CANDLES]
    rows = [(r.open, r.close, r.high, r.low, round(r.close * r.volume, 2), int(r.volume),
             f"{d.date()} 00:00:00", f"{d.date()} 23:59:59") for d, r in part.iterrows()]
    return {"candles": block(cols, rows)}


def hourly_rows(day, daily_close: float) -> list[tuple]:
    """Часовые свечи дня: последняя закрывается по дневному закрытию, объём 100, 200, … 900."""
    out = []
    for i, hour in enumerate(HOURS):
        c = round(daily_close * (1 + (i - 8) * 0.001), 6)
        out.append((round(c * 0.999, 6), c, round(c * 1.002, 6), round(c * 0.998, 6), 0.0, 100 * (i + 1),
                    f"{day.date()} {hour}:00:00", f"{day.date()} {hour}:59:59"))
    return out


def _history(secid: str, q: dict) -> dict:
    df = _window(ohlc(secid), q)
    start = int(q.get("start") or 0)
    part = df.iloc[start:start + PAGE_HISTORY]
    rows = [(secid, d.date().isoformat(), r.open, r.high, r.low, r.close) for d, r in part.iterrows()]
    cols = ["SECID", "TRADEDATE", "OPEN", "HIGH", "LOW", "CLOSE"]
    if SECURITIES[secid]["cls"] == "bond":
        cols += ["FACEVALUE", "ACCINT", "FACEUNIT", "CURRENCYID"]
        rows = [(*r, 1000, d.day / 2, "SUR", "SUR") for r, d in zip(rows, part.index)]
    return {"history": block(cols, rows),
            "history.cursor": block(["INDEX", "TOTAL", "PAGESIZE"], [(start, len(df), PAGE_HISTORY)])}


def _bond_history_all_boards(secid: str, q: dict) -> dict:
    """История облигации по всем режимам (/history/engines/stock/markets/bonds/securities/{id}): полная цена в «Моём портфеле».
    Строки основного режима; CLOSE и LEGALCLOSEPRICE — закрытие, ACCINT — синтетический НКД (как у board-истории), номинал 1000 ₽."""
    df = _window(ohlc(secid), q)
    start = int(q.get("start") or 0)
    part = df.iloc[start:start + PAGE_HISTORY]
    board = SECURITIES[secid]["board"]
    data = {"TRADEDATE": None, "BOARDID": board, "CLOSE": None, "LEGALCLOSEPRICE": None, "ACCINT": None,
            "FACEVALUE": 1000, "FACEUNIT": "SUR", "CURRENCYID": "SUR", "SECID": secid}
    cols = (q.get("history.columns") or "SECID,TRADEDATE,BOARDID,CLOSE,LEGALCLOSEPRICE,ACCINT,FACEVALUE,FACEUNIT,CURRENCYID").split(",")
    rows = []
    for d, r in part.iterrows():
        row = {**data, "TRADEDATE": d.date().isoformat(), "CLOSE": r.close, "LEGALCLOSEPRICE": r.close, "ACCINT": d.day / 2}
        rows.append(tuple(row.get(c) for c in cols))
    return {"history": block(cols, rows),
            "history.cursor": block(["INDEX", "TOTAL", "PAGESIZE"], [(start, len(df), PAGE_HISTORY)])}


def _bondization(secid: str, q: dict) -> dict:
    dates = pd.date_range("2021-11-17", "2041-05-15", freq="182D").union(pd.DatetimeIndex(["2041-05-15"]))
    rows = [(secid, d.date().isoformat(), 35.4, 35.4, 7.1) for d in dates]
    start = int(q.get("start") or 0)
    lim = int(q.get("limit") or 100)
    return {"coupons": block(["secid", "coupondate", "value", "value_rub", "valueprc"], rows[start:start + lim]),
            "coupons.cursor": block(["INDEX", "TOTAL", "PAGESIZE"], [(start, len(rows), lim)]),
            "amortizations": block(["secid", "amortdate", "value", "value_rub"],
                                   [(secid, "2041-05-15", 1000, 1000)][start:start + lim]),
            "amortizations.cursor": block(["INDEX", "TOTAL", "PAGESIZE"], [(start, 1, lim)]),
            "offers": block(["secid", "offerdate", "offertype"], [])}


SECTOR_KEYS = ("MOEXOG", "MOEXEU", "MOEXMM", "MOEXFN", "MOEXCN", "MOEXCH", "MOEXIT", "MOEXRE", "MOEXTN")


def _sector_candles(key: str) -> dict:
    """Месячные свечи отраслевого индекса (детерминированная синусоида: общий рынок + своя часть)."""
    import math
    k = sum(map(ord, key))
    v, rows = 1000.0, []
    for i in range(72):
        v *= 1 + 0.04 * math.sin(i * 1.3) + 0.03 * math.sin(i * (0.5 + k % 7))
        rows.append((f"{2019 + i // 12}-{i % 12 + 1:02d}-01 00:00:00", round(v, 2)))
    return {"candles": block(["begin", "close"], rows)}


# коды табло индексов из web/lib/indices-catalog.js (всё, кроме файлов ЦБ и металлов валютного рынка)
BOND_KEYS = ("RGBI", "RGBITR", "RUABITR", "RUGBITR1Y", "RUGBITR3Y", "RUGBITR5Y", "RUGBITR5+", "RUGBITR10Y",
             "RUCBTRNS", "RUCBHYTR", "RUMBTRNS")
RATE_KEYS = ("RUSFAR", "RUSFAR1W", "RUSFAR1M")
BOARD_KEYS = SECTOR_KEYS + ("IMOEX", "RTSI", "MOEXBC", "MOEXBMI", "MCXSM", "MCFTR", "MCFTRR", "MEBCTR", "MOEX10", "MRBC",
                            "MIPO", "MOEXINN", "MXSHAR", "RUPCI", "RUPMI", "RUPAI", "IRDIVTR") + BOND_KEYS + RATE_KEYS
METAL_KEYS = ("GLDRUB_TOM", "SLVRUB_TOM", "PLTRUB_TOM", "PLDRUB_TOM")


def _columns(q: dict, blocks: dict) -> dict:
    out = {}
    for name, rows in blocks.items():
        cols = (q.get(f"{name}.columns") or ",".join(rows[0])).split(",")
        out[name] = block(cols, [tuple(r.get(c) for c in cols) for r in rows])
    return out


def _index_board(q: dict) -> dict:
    """Табло рынка index. Особые строки: RUSFAR* — ставка 13,75 (−0,08 п. п.); IRDIVTR — без значения внутри дня
    (LASTVALUE = 0, изменение −1,12 % в PREV_DAY_CLOSE_CHANGEPRC)."""
    sec, md = [], []
    for i, k in enumerate(BOARD_KEYS):
        chg = round(0.3 * (i % 10) - 1.2, 2)
        row = {"SECID": k, "BOARDID": "SNDX", "CURRENTVALUE": 1000.0 + i, "LASTVALUE": 999.0, "LASTCHANGE": 1.0,
               "LASTCHANGEPRC": chg, "PREV_DAY_CLOSE_CHANGEPRC": chg, "UPDATETIME": "18:50:00",
               "TRADEDATE": str(LAST_DAY.date())}
        if k in RATE_KEYS:
            row.update(CURRENTVALUE=13.75, LASTVALUE=13.83, LASTCHANGE=-0.08, LASTCHANGEPRC=-0.58)
        if k == "IRDIVTR":
            row.update(LASTVALUE=0, LASTCHANGE=0, LASTCHANGEPRC=0, PREV_DAY_CLOSE_CHANGEPRC=-1.12)
        sec.append({"SECID": k, "BOARDID": "SNDX", "NAME": f"Индекс {k}", "SHORTNAME": k})
        md.append(row)
    return _columns(q, {"securities": sec, "marketdata": md})


def _closes(key: str) -> pd.Series:
    """Дневные закрытия за два года для рядов, которых нет в SECURITIES."""
    idx = pd.bdate_range(end=LAST_DAY, periods=520)
    rng = np.random.default_rng(zlib.crc32(key.encode()))
    return pd.Series(1000.0 * np.cumprod(1 + rng.normal(0.0002, 0.01, len(idx))), index=idx).round(2)


def _recent_candles(key: str, q: dict) -> dict:
    s = _window(_closes(key), q)
    return {"candles": block(["begin", "close"], [(f"{d.date()} 00:00:00", v) for d, v in s.items()])}


def _members(key: str) -> dict:
    """Состав: у индексов облигаций — облигации, у MOEXBMI — 25 бумаг (кнопка «Показать ещё»), у прочих SBER и GAZP."""
    if key in BOND_KEYS:
        rows = [("SU26238RMFS4", "ОФЗ 26238", 100.0)]
    elif key == "MOEXBMI":
        rows = [(f"AA{i:02d}", f"Бумага {i}", 4.0) for i in range(25)]
    else:
        rows = [("SBER", "Сбербанк", 60.0), ("GAZP", "ГАЗПРОМ ао", 40.0)]
    return {"analytics": block(["indexid", "tradedate", "ticker", "shortnames", "secids", "weight"],
                               [(key, str(LAST_DAY.date()), t, n, t, w) for t, n, w in rows])}


def respond(url: str):
    """(status, body | None) для URL iss.moex.com; None — маршрут не знаком (тест должен упасть)."""
    u = urlparse(url)
    path = unquote(u.path)
    q = {k: v[-1] for k, v in parse_qs(u.query).items()}
    m = re.fullmatch(r"/iss/securities\.json", path)
    if m:
        return 200, _search(q)
    m = re.fullmatch(r"/iss/securities/([^/]+)\.json", path)
    if m:
        sid = m.group(1).upper()
        if sid not in SECURITIES:     # ISS отвечает 200 с пустыми блоками
            return 200, {"description": block(["name", "title", "value"], []),
                         "boards": block(["secid", "boardid", "market", "engine", "is_primary"], [])}
        return 200, {**_description(sid), **_boards(sid)}
    m = re.fullmatch(r"/iss/engines/[^/]+/markets/[^/]+/boards/([^/]+)/securities/([^/]+)/candles\.json", path)
    if m and m.group(2) in SECURITIES:
        return 200, _candles(m.group(2), q, board=m.group(1))
    # индексы: дневные свечи рынка index (без режима) и граница их начала
    m = re.fullmatch(r"/iss/engines/stock/markets/index/securities/([^/]+)/candles\.json", path)
    if m and m.group(1) in SECURITIES:
        return 200, _candles(m.group(1), q)
    if m and m.group(1) in BOARD_KEYS:
        monthly = q.get("interval") == "31" and m.group(1) in SECTOR_KEYS
        return 200, _sector_candles(m.group(1)) if monthly else _recent_candles(m.group(1), q)
    if path == "/iss/engines/stock/markets/index/securities.json" and not q.get("securities"):
        return 200, _index_board(q)
    m = re.fullmatch(r"/iss/statistics/engines/stock/markets/index/analytics/([^/]+)\.json", path)
    if m and m.group(1) in BOARD_KEYS:
        return 200, _members(m.group(1))
    m = re.fullmatch(r"/iss/engines/currency/markets/selt/boards/CETS/securities/([^/]+)/candles\.json", path)
    if m and m.group(1) in METAL_KEYS:
        return 200, _recent_candles(m.group(1), q)
    m = re.fullmatch(r"/iss/engines/currency/markets/selt/boards/CETS/securities/([^/]+)\.json", path)
    if m and m.group(1) in METAL_KEYS:
        return 200, _columns(q, {"marketdata": [{"LAST": 7500.0, "LASTTOPREVPRICE": 0.5, "SYSTIME": f"{LAST_DAY.date()} 18:50:00"}]})
    if re.fullmatch(r"/iss/securitygroups/stock_index/collections/stock_index_\w+/securities\.json", path):
        return 200, {"securities": block(["SECID"], [("IMOEX",)]),
                     "securities.cursor": block(["INDEX", "TOTAL", "PAGESIZE"], [(0, 40, 1)])}
    m = re.fullmatch(r"/iss/engines/stock/markets/index/securities/([^/]+)/candleborders\.json", path)
    if m and m.group(1) in SECURITIES:
        return 200, {"borders": block(["begin", "end", "interval", "board_group_id"], [
            (f"{INDEX_CANDLES_FROM} 00:00:00", f"{LAST_DAY.date()} 18:50:00", 24, 9),
            ("2011-12-01 00:00:00", f"{LAST_DAY.date()} 18:50:00", 31, 9)])}
    m = re.fullmatch(r"/iss/engines/stock/markets/(?:shares|bonds)/boards/[^/]+/securities/([^/]+)/candleborders\.json", path)
    if m and m.group(1) in SECURITIES:
        end = f"{LAST_DAY.date()} 18:59:59"
        return 200, {"borders": block(["begin", "end", "interval", "board_group_id"], [
            (f"{ohlc(m.group(1)).index[-HOURLY_DAYS].date()} 10:00:00", end, 60, 57),
            (f"{SECURITIES[m.group(1)]['start']} 00:00:00", end, 24, 57)])}
    m = re.fullmatch(r"/iss/engines/[^/]+/markets/[^/]+/boards/[^/]+/securities/([^/]+)\.json", path)
    if m and m.group(1) in SECURITIES:
        return 200, _snapshot(m.group(1))
    m = re.fullmatch(r"/iss/engines/stock/markets/(shares|bonds)/boards/([A-Z0-9]+)/securities\.json", path)
    if m:
        return 200, _board_table(m.group(1), m.group(2), q)
    m = re.fullmatch(r"/iss/engines/stock/markets/([^/]+)/securities\.json", path)
    if m and q.get("securities"):
        return 200, _batch(m.group(1), q)
    m = re.fullmatch(r"/iss/history/engines/stock/markets/index/securities/([^/]+)\.json", path)
    if m and m.group(1) in SECURITIES:
        return 200, _history(m.group(1), q)
    if m and m.group(1) in BOARD_KEYS:
        c = _window(_closes(m.group(1)), q)
        start = int(q.get("start") or 0)
        return 200, {"history": block(["TRADEDATE", "CLOSE"], [(d.date().isoformat(), v) for d, v in c.iloc[start:start + PAGE_HISTORY].items()]),
                     "history.cursor": block(["INDEX", "TOTAL", "PAGESIZE"], [(start, len(c), PAGE_HISTORY)])}
    m = re.fullmatch(r"/iss/history/engines/stock/markets/bonds/boards/[^/]+/securities/([^/]+)\.json", path)
    if m and m.group(1) in SECURITIES:
        return 200, _history(m.group(1), q)
    m = re.fullmatch(r"/iss/history/engines/stock/markets/bonds/securities/([^/]+)\.json", path)
    if m and m.group(1) in SECURITIES and SECURITIES[m.group(1)]["cls"] == "bond":
        return 200, _bond_history_all_boards(m.group(1), q)
    m = re.fullmatch(r"/iss/securities/([^/]+)/dividends\.json", path)
    if m and m.group(1) in SECURITIES:
        return 200, {"dividends": block(["secid", "registryclosedate", "value", "currencyid"], [])}
    if re.fullmatch(r"/iss/statistics/engines/stock/splits(/[^/]+)?\.json", path):   # дроблений у синтетики нет
        return 200, {"splits": block(["tradedate", "secid", "before", "after"], [])}
    m = re.fullmatch(r"/iss/statistics/engines/stock/markets/bonds/bondization/([^/]+)\.json", path)
    if m and m.group(1) in SECURITIES:
        return 200, _bondization(m.group(1), q)
    return None


def symbol_stats() -> dict:
    """Синтетический public/data/symbol_stats.json (формат контракта) — для рейтинга и лидеров на главной."""
    def item(cls, k):
        base = {"sharpe": 0.5 + k / 10, "sortino": 0.8 + k / 10, "omega": 1.2 + k / 20, "calmar": 0.3 + k / 20,
                "martin": 1.0 + k / 5, "cagr": 0.1 + k / 100, "volatility": 0.25, "max_drawdown": -0.4, "months": 120}
        return {"class": cls, "tr": cls == "share", **base, "rank": {r: 20.0 * k for r in ("sharpe", "sortino", "omega", "calmar", "martin")},
                "score": 20.0 * k}
    items = {"SBER": item("share", 4), "GAZP": item("share", 1), "LKOH": item("share", 5),
             "LQDT": item("fund", 3), "TMOS": item("fund", 2)}
    return {"updated": f"{TODAY.isoformat()}T03:00:00+00:00", "source": "ISS MOEX (расчёт FinServ)",
            "total_return": True, "rf": 0.16,
            "window": {"from": "2016-09-30", "till": "2026-09-30", "max_months": 120, "min_months": 36},
            "classes": {"share": {"n": 3}, "fund": {"n": 2}}, "items": items}
