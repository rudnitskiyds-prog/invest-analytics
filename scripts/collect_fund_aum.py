"""СЧА биржевых фондов из ISS Мосбиржи -> public/data/fund_aum.json.

Источник — история расчётной цены пая (iNAV) на рынке index, борд INAV: поле CAPITALIZATION = СЧА фонда, ₽.
CAPITALIZATION приходит в валюте iNAV (CURRENCYID) — пересчитывается в рубли по курсу ЦБ на ту же дату.
secid iNAV — обычно <тикер>A, иначе ищем бумагу «iNAV <тикер>» (EQMXE, ESGEG...).
Список фондов — биржевые из rusetfs_funds.json (сформированные) и tinvest_etfs.json.
Запуск: python -m scripts.collect_fund_aum (нужна сеть; ISS_CA_BUNDLE — как у остальных сборщиков).
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
from pathlib import Path

from core.data import cbr, iss

DATA = Path(__file__).resolve().parent.parent / "public" / "data"


def tickers() -> list[str]:
    out = set()
    for name, ok in (("rusetfs_funds", lambda r: r.get("trade_status") in ("Сформирован", "Торгуется")),
                     ("tinvest_etfs", lambda r: not str(r.get("name", "")).lower().startswith("finex"))):
        p = DATA / f"{name}.json"
        if p.exists():
            out |= {r["ticker"] for r in json.loads(p.read_text(encoding="utf-8")).get("data", []) if r.get("ticker") and ok(r)}
    return sorted(out)


def aum(tk: str, start: str):
    """-> (СЧА ₽, дата 'YYYY-MM-DD', secid iNAV, валюта iNAV) или None (нет значения > 0 или курса)."""
    cands = [tk + "A"]
    try:
        cands += [r.secid for r in iss.search(tk).itertuples()
                  if "inav" in str(r.shortname).lower() and tk in str(r.shortname) + str(r.secid)]
    except Exception:
        pass
    for sid in dict.fromkeys(cands):
        try:
            h = iss.history(sid, start, engine="stock", market="index")
            h = h[h["CAPITALIZATION"].astype(float) > 0] if len(h) else h
            if not len(h):
                continue
            day, cur = h.index[-1].strftime("%Y-%m-%d"), cbr.normalize_currency(h["CURRENCYID"].iloc[-1])
            value = float(h["CAPITALIZATION"].iloc[-1]) * cbr.currency_rate_on(cur, day)
        except Exception as e:  # нет курса/ISS: лучше без СЧА, чем в чужой валюте
            print(f"  {sid}: {type(e).__name__}: {str(e)[:120]}", file=sys.stderr)
            continue
        return value, day, sid, cur
    return None


def main() -> int:
    start = (dt.date.today() - dt.timedelta(days=21)).isoformat()
    funds, miss = {}, []
    for tk in tickers():
        r = aum(tk, start)
        if r:
            funds[tk] = {"aum_rub": round(r[0], 2), "date": r[1], "inav": r[2], "currency": r[3]}
        else:
            miss.append(tk)
    out = DATA / "fund_aum.json"
    if not funds:  # сеть/ISS недоступны — рабочий файл не затираем
        print("ОШИБКА: СЧА не получено ни по одному фонду", file=sys.stderr)
        return 1
    tmp = out.with_suffix(".tmp")
    tmp.write_text(json.dumps({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                               "source": "ISS Мосбиржи, iNAV (CAPITALIZATION)", "funds": funds, "missing": miss},
                              ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, out)
    print(f"СЧА: {len(funds)} фондов, нет iNAV: {len(miss)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
