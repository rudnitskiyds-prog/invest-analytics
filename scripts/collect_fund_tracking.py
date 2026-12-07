"""Сборщик public/data/fund_tracking.json: TD/TE индексных фондов относительно индекса.

Фонд -> индекс: public/data/fund_benchmarks.json. Цены фонда и индекса — ISS (core/data/iss.py),
расчёт — core/analytics/tracking.py. Фонд без тикера (ОПИФ) или без истории индекса в ISS пропускается
с причиной в поле skipped. Запуск: python -m scripts.collect_fund_tracking (нужна сеть).
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
from pathlib import Path

import pandas as pd

from core.analytics.tracking import PERIODS, clean_glitches, daily_series, tracking_report
from core.data import cbr, iss

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
YEARS = 2
MIN_POINTS = 20
MIN_INAV_COMMON = 60  # меньше общих дат с индексом — iNAV не используем
# нетто-версии индексов (за вычетом налога на дивиденды для резидентов): сравнение с покупкой акций напрямую
NET_INDEX = {"MCFTR": "MCFTRR", "MCF2TR": "MCF2TRR"}
# индексы в валюте (CURRENCYID истории ISS), а паи фондов — в рублях.
# ponytail: список вручную (все коды fund_benchmarks.json проверены 07.12.2026); новый валютный бенчмарк — дописать сюда
FOREIGN_INDEX = {"RUCEU": "USD", "RUEUESG": "USD", "RUCNYTR": "CNY"}


def to_rub(idx: pd.Series, currency: str, start: str) -> pd.Series:
    """Индекс в валюте -> в рублях по курсу ЦБ, установленному по итогам того же дня (он датирован следующим
    рабочим днём). Дни, для которых такого курса ещё нет, отбрасываются."""
    rate = cbr.currency_rate(currency, start, (dt.date.today() + dt.timedelta(days=7)).isoformat())
    pos = rate.index.searchsorted(idx.index, side="right")
    ok = pos < len(rate)
    return idx[ok] * rate.to_numpy()[pos[ok]]


def _round(d):
    return None if d is None else {k: (round(v, 6) if isinstance(v, float) else v) for k, v in d.items()}


def fund_prices(tk: str, start: str):
    """Официальная цена закрытия (LEGALCLOSEPRICE) по режимам ISS: TQTF до июня 2026 + текущий режим.
    Свечной close захватывает вечернюю сессию, индекс считается до 18:50 — разница шумит в TE."""
    info = iss.resolve(tk)
    parts = []
    boards = [(b, a, t) for b, a, t in info.get("boards_hist", []) if t >= start] + [(info["board"], start, None)]
    for board, _, _ in boards:
        h = iss.history(tk, start, engine=info["engine"], market=info["market"], board=board)
        if h.empty:
            continue
        px = h["LEGALCLOSEPRICE"].where(h["LEGALCLOSEPRICE"] > 0) if "LEGALCLOSEPRICE" in h else h["CLOSE"]
        parts.append(px.fillna(h["CLOSE"]).dropna())
    if not parts:
        return None
    s = pd.concat(parts).sort_index()
    return s[~s.index.duplicated(keep="last")].astype(float)


def inav_prices(tk: str, start: str, idx: pd.Series, all_sessions: bool = False):
    """iNAV фонда: чаще <тикер>A, иначе (EQMXE, ESGEG, PRIER...) ищем в ISS бумаги «iNAV <тикер>».
    all_sessions=False — значение за основную сессию (tradingsession=1, как MCFTR и цена закрытия), при
    пустом ряде — значение ISS по умолчанию (с доп. сессией); True — сразу по умолчанию (для MCF2TR).
    -> (ряд, есть_скачок, за_все_сессии) или (None, False, False): нет ряда / общих дат с индексом меньше MIN_INAV_COMMON.
    Ведущие точки со скачком > 50 % отбрасываются (BCSWA: 271 при номинале ~10); скачок в середине
    ряда не правим, только возвращаем флаг."""
    cands = [tk + "A"]
    try:
        q = iss.search(tk)
        cands += [r.secid for r in q.itertuples()
                  if "inav" in str(r.shortname).lower() and tk in str(r.shortname) + str(r.secid)]
    except Exception:
        pass
    for ts in ([None] if all_sessions else [1, None]):
        for sid in dict.fromkeys(cands):
            try:
                x = iss.index_history(sid, start, tradingsession=ts)
            except Exception:
                continue
            while len(x) > 1 and abs(x.iloc[1] / x.iloc[0] - 1) > 0.5:
                x = x.iloc[1:]
            if len(x.index.intersection(idx.index)) >= MIN_INAV_COMMON:
                return x, bool((x.pct_change().abs() > 0.5).any()), ts is None and not all_sessions
    return None, False, False


def quality_note(basis: str, p1y, comm, jump: bool = False, sessions: bool = False, mapping: str | None = None) -> str | None:
    """Пометки качества: слабая связь с индексом, TD заметно отличается от комиссии, нет iNAV, скачок в iNAV,
    ручная пометка сопоставления (mapping_note из fund_benchmarks.json)."""
    notes = []
    if p1y:
        if (p1y["r2"] or 0) < 0.8:
            notes.append(f"Слабая связь с индексом (R² {p1y['r2'] or 0:.2f})")
        if comm is not None and abs(abs(p1y["td_ann"]) - comm) > 0.03:
            notes.append("TD заметно отличается от комиссии")
    if basis == "market":
        notes.append("Нет iNAV: считано по рыночной цене")
    if sessions:
        notes.append("iNAV за все сессии")
    if jump:
        notes.append("скачок цены в ряду iNAV")
    if mapping:
        notes.append(mapping[0].upper() + mapping[1:])
    return "; ".join(notes) or None


def _data(name: str, key: str = "data") -> list:
    p = DATA / f"{name}.json"
    return json.loads(p.read_text(encoding="utf-8")).get(key, []) if p.exists() else []


def platform_commissions() -> dict:
    """{тикер: комиссия, % год.} — тот же порядок источников, что у скринера (web/lib/screener.js):
    RusETFs, затем T-Invest, затем полная комиссия из витрины ЦБ (fee_total_pct, по ISIN); нули — нет данных."""
    ti = {r.get("ticker"): r for r in _data("tinvest_etfs")}
    rus = {r.get("ticker"): r for r in _data("rusetfs_funds")}
    cbr = {r.get("isin"): r for r in _data("cbr_funds", "funds") if r.get("isin")}
    out = {}
    for tk in (set(ti) | set(rus)) - {None}:
        r, t = rus.get(tk, {}), ti.get(tk, {})
        c = cbr.get(t.get("isin") or r.get("isin"), {})
        fee = next((v for v in (r.get("commission_pct"), t.get("fixed_commission"), c.get("fee_total_pct")) if v and v > 0), None)
        if fee is not None:
            out[tk] = fee
    return out


def build_fund(b: dict, start: str):
    """-> (запись фонда | None, причина пропуска | None)."""
    tk = b.get("ticker")
    if not tk:
        return None, "нет биржевого тикера (ОПИФ, торгов на бирже нет)"
    try:
        idx = iss.index_history(b["index_code"], start)
    except Exception as e:  # сеть/ISS: один фонд не должен ронять сборку
        return None, f"ошибка ISS по индексу {b['index_code']}: {e}"
    if len(idx) < MIN_POINTS:
        return None, f"нет истории индекса {b['index_code']} в ISS"
    currency = FOREIGN_INDEX.get(b["index_code"])
    if currency:
        try:
            idx = to_rub(idx, currency, start)
        except Exception as e:  # без курса сравнение рубля с валютой бессмысленно
            return None, f"индекс {b['index_code']} в {currency}: нет курса ЦБ ({e})"
    basis, jump, sessions = "inav", False, False
    try:
        # расчётная стоимость пая (iNAV) — индекс <тикер>A на рынке index; как в расчётной книге
        fund, jump, sessions = inav_prices(tk, start, idx, b["index_code"] == "MCF2TR")
        if fund is None:
            basis, fund = "market", fund_prices(tk, start)
    except Exception as e:
        return None, f"ошибка ISS по фонду: {e}"
    if fund is None or len(fund) < MIN_POINTS:
        return None, "мало котировок фонда в ISS"
    comm = b["commission_pct"] / 100 if b.get("commission_pct") is not None else None
    glitches = []
    if basis == "inav":  # сбои публикации iNAV (взаимно гасящиеся всплески) — не ошибка фонда
        fund, glitches = clean_glitches(fund, idx)
    rep = tracking_report(fund, idx, comm)
    net_code = NET_INDEX.get(b["index_code"])
    if net_code:  # TD против нетто-индекса, годовая, по тем же периодам
        try:
            net = iss.index_history(net_code, start)
            nrep = tracking_report(fund, net, comm) if len(net) >= MIN_POINTS else {}
        except Exception:
            nrep = {}
        for p_ in PERIODS:
            if rep.get(p_) and nrep.get(p_):
                rep[p_]["td_vs_net_ann"] = nrep[p_]["td_ann"]
                rep[p_]["td_vs_net_total"] = nrep[p_]["td_total"]
    if rep["all"] is None:
        return None, "нет общих дат фонда и индекса"
    ser = daily_series(fund, idx, "1Y")
    rec = {k: b.get(k) for k in ("ticker", "name", "issuer", "asset_type", "index_code", "index_name",
                                 "strategy", "commission_pct")}
    note = quality_note(basis, rep["1Y"], comm, jump, sessions, b.get("mapping_note"))
    if glitches:
        g = f"Исключено дней со сбоем публикации iNAV или сдвигом учёта на день: {len(glitches)} ({', '.join(glitches[:4])}{'…' if len(glitches) > 4 else ''})"
        note = f"{note}; {g}" if note else g
    if currency:
        g = f"Индекс в {currency} пересчитан в рубли по курсу ЦБ"
        note = f"{note}; {g}" if note else g
    rec.update(quality_note=note, price_basis=basis, index_currency=currency, net_index_code=net_code, glitch_dates=glitches,
               aum_rub=b.get("aum_rub"), pdu_limit_pct=b.get("pdu_limit_pct"),
               first_date=str(max(fund.index[0], idx.index[0]).date()),
               last_date=ser["dates"][-1],
               periods={p: _round(rep[p]) for p in PERIODS}, series=ser)
    return rec, None


def main() -> int:
    bench = json.loads((DATA / "fund_benchmarks.json").read_text(encoding="utf-8"))
    start = (dt.date.today() - dt.timedelta(days=365 * YEARS + 10)).isoformat()
    funds, skipped = [], []
    fees = platform_commissions()
    for b in bench:
        if b.get("ticker") in fees:  # commission_pct таблицы ПДУ — только запасное значение
            b = {**b, "commission_pct": fees[b["ticker"]]}
        rec, why = build_fund(b, start)
        if rec:
            funds.append(rec)
        else:
            skipped.append({"ticker": b.get("ticker") or b.get("isin"), "reason": why})
        print(f"{b.get('ticker') or b.get('isin')}: {'ок' if rec else why}")
    target = DATA / "fund_tracking.json"
    try:
        prev = len(json.loads(target.read_text(encoding="utf-8")).get("funds", []))
    except (OSError, ValueError):
        prev = 0
    if not funds or len(funds) < 0.5 * prev:
        print(f"ОШИБКА: посчитано {len(funds)} (в прошлом файле {prev}) — fund_tracking.json не изменён",
              file=sys.stderr)
        return 1
    out = {"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
           "source": "ISS Мосбиржи; сопоставление фонд→индекс: таблица проекта (ПДУ фондов)",
           "history_years": YEARS, "periods": list(PERIODS), "funds": funds, "skipped": skipped}
    tmp = target.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, target)
    print(f"посчитано {len(funds)}, пропущено {len(skipped)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
