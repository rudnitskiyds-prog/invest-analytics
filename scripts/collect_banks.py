"""Банки (кредитные организации) для public/data/issuers.json: отчётность РСБУ из форм 101 и 102 Банка России
(SOAP https://www.cbr.ru/CreditInfoWebServ/CreditOrgInfo.asmx), у банков нет КФО в ГИР БО. web/CONTRACT.md, «Эмитенты».

Связь с тикером: ОГРН эмитента из ISS (/emitters/<id>) = ОГРН кредитной организации в ЦБ (SearchByNameXML по словам
названия, совпадение только по полному ОГРН, затем сверка в CreditInfoByRegCodeShortXML). Нет совпадения — не банк.
Вызывается из collect_issuers.main(): collect_banks(issuers, previous) правит только ключи банков в словаре issuers.
Единицы форм 101 (iitg) и 102 (tp3) — тысячи рублей (в values — млн руб.).
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import time
import xml.etree.ElementTree as ET
from typing import Optional

import requests

CBR_URL = "https://www.cbr.ru/CreditInfoWebServ/CreditOrgInfo.asmx"
BASIS = "РСБУ (формы 101 и 102 Банка России)"
FIRST_DATE = "2025-01-01"          # самая ранняя дата формы: итоги 2024 года
PAUSE_S = 0.3
GENERIC = {"пао", "ао", "оао", "зао", "банк", "акб", "кб", "публичное", "акционерное", "общество", "коммерческий",
           "акционерный", "российский", "международная", "компания", "группа"}
VALUE_KEYS = ("revenue", "operating_profit", "net_income_total", "net_income_parent", "net_income_parent_continuing",
              "total_assets", "total_liabilities", "equity_total", "equity_parent", "intangibles", "cash", "debt", "lease",
              "lease_payments", "cfo", "capex", "depreciation", "dividends_paid", "eps_basic", "shares_mln")

# Баланс из оборотной ведомости (форма 101, план А, итоговые остатки в рублях): семейства счетов по Положению 579-П.
# Капитал: 102–109 и 701–708 (пассив минус актив: выкупленные акции, убыток). 303 (внутрибанковские) и итоги — вне баланса.
CAPITAL = re.compile(r"^(10[2-9]|70[1-8])")
ACTIVE = ("20", "319", "32", "44", "45", "46", "470", "471", "472", "47.1", "477", "478", "50", "51", "60.", "601", "602",
          "604", "606", "608", "609", "610", "619", "620", "621")
PASSIVE = ("31", "329", "40", "41", "42", "43", "476", "520", "523", "524", "525", "615")
# остальные (30x, 474, 475, 526, 603…) — по знаку остатка: дебет в активы, кредит в обязательства


# ------------------------------------------------------------------ чистые функции
def _xml(text: str) -> ET.Element:
    return ET.fromstring(re.sub(r"^\s*<\?xml[^>]*\?>", "", text))


def _f(x) -> Optional[float]:
    try:
        return float(str(x).replace(",", "."))
    except (TypeError, ValueError):
        return None


def parse_search(text: str) -> list[dict]:
    """SearchByNameXML → [{regnum, ogrn, name}]."""
    return [{"regnum": (e.findtext("cregnum") or "").strip(), "ogrn": (e.findtext("OGRN") or "").strip(),
             "name": (e.findtext("OrgName") or "").strip()} for e in _xml(text).iter("EnumCredits")]


def parse_short_ogrn(text: str) -> Optional[str]:
    """CreditInfoByRegCodeShortXML → ОГРН."""
    v = (_xml(text).findtext(".//ogrn") or "").strip()
    return v or None


def parse_dates(text: str) -> list[str]:
    """GetDatesForF101/F102 → ['2025-01-01', …]."""
    return sorted({(e.text or "")[:10] for e in _xml(text).iter() if e.tag.rsplit("}", 1)[-1] == "dateTime" and e.text})


def parse_f101(text: str) -> list[dict]:
    """Data101FNewXML → строки плана А: {ap: '1'|'2', num, v} (v — итоговый остаток на дату, тыс. руб.)."""
    out = []
    for e in _xml(text).iter("F101"):
        if e.findtext("pln") == "А" and e.findtext("numsc") != "ITGAP" and _f(e.findtext("iitg")) is not None:
            out.append({"ap": e.findtext("ap"), "num": e.findtext("numsc").strip(), "v": _f(e.findtext("iitg"))})
    return out


def parse_f102(text: str) -> dict[str, float]:
    """Data102FXML → {символ: tp3} (тыс. руб., нарастающим итогом с начала года)."""
    return {s: _f(e.findtext("tp3")) for e in _xml(text).iter("F102")
            if (s := e.findtext("symbol")) and _f(e.findtext("tp3")) is not None}


def net_income(f102: dict) -> Optional[float]:
    """Прибыль (убыток) после налогообложения: символ 61101 минус 61102, млн руб."""
    if "61101" not in f102 and "61102" not in f102:
        return None
    return (f102.get("61101", 0.0) - f102.get("61102", 0.0)) / 1000


def balance(rows: list[dict]) -> dict:
    """Строки формы 101 → {total_assets, total_liabilities, equity_total, profit706} (млн руб.).
    По счёту: нетто = актив − пассив; активные семейства — всегда в активы (резервы — контрактивные остатки), пассивные —
    в обязательства, смешанные — по знаку. Капитал (102–109, 701–708) = пассив − актив, прибыль текущего года — в 706."""
    net: dict[str, float] = {}
    for r in rows:
        n = r["num"]
        if n == "303" or n.startswith("303."):
            continue
        net[n] = net.get(n, 0.0) + (r["v"] if r["ap"] == "1" else -r["v"])
    a = l = e = p706 = 0.0
    for n, v in net.items():
        if CAPITAL.match(n):
            e -= v
            p706 -= v if n.startswith("706") else 0.0
        elif n.startswith(PASSIVE) and not n.startswith("319"):
            l -= v
        elif n.startswith(ACTIVE):
            a += v
        elif v >= 0:
            a += v
        else:
            l -= v
    k = 1000.0
    return {"total_assets": a / k, "total_liabilities": l / k, "equity_total": e / k, "profit706": p706 / k}


def check_period(b: dict, ni: Optional[float]) -> list[str]:
    """Проверки: активы = обязательства + капитал (±0,5 %); прибыль формы 102 = результат счёта 706 в форме 101 (±1 %)."""
    out = []
    a, l, e = b["total_assets"], b["total_liabilities"], b["equity_total"]
    if a <= 0 or abs(a - l - e) > abs(a) * 0.005:
        out.append(f"баланс не сходится: активы {a:,.0f} ≠ обязательства {l:,.0f} + капитал {e:,.0f} млн руб.")
    if ni is None:
        out.append("нет прибыли после налогообложения в форме 102")
    elif abs(b["profit706"]) > 1 and abs(ni - b["profit706"]) > max(abs(ni) * 0.01, 1.0):
        out.append(f"прибыль формы 102 {ni:,.0f} ≠ результат счёта 706 формы 101 {b['profit706']:,.0f} млн руб.")
    return out


def period_of(date: str) -> Optional[tuple[str, str, int]]:
    """Дата формы (1-е число) → (ключ периода, конец потока, месяцев): 1 января — прошлый год, 1 июля — полугодие."""
    d = dt.date.fromisoformat(date)
    if d.day != 1 or d.month not in (1, 7) or date < FIRST_DATE:
        return None
    if d.month == 1:
        return str(d.year - 1), f"{d.year - 1}-12-31", 12
    return f"{d.year}-H1", f"{d.year}-06-30", 6


def build_period(regnum: str, date: str, f101_text: str, f102_text: str) -> Optional[dict]:
    """Ответы ЦБ на дату → период контракта; нет данных (пустые формы) — None."""
    po = period_of(date)
    rows, f102 = parse_f101(f101_text), parse_f102(f102_text)
    if not po or not rows or not f102:
        return None
    key, end, months = po
    b, ni = balance(rows), net_income(f102)
    issues = check_period(b, ni)
    v = {k: None for k in VALUE_KEYS} | {"shares_derived": False}
    v.update({k: round(b[k], 3) for k in ("total_assets", "total_liabilities", "equity_total")})
    v["equity_parent"] = v["equity_total"]
    if ni is not None:
        v.update({k: round(ni, 3) for k in ("net_income_total", "net_income_parent", "net_income_parent_continuing")})
    return {"period": key, "end": end, "months": months, "report_id": f"cbr:{regnum}:{date}", "from": key,
            "status": "review" if issues else "ok", "issues": issues, "values": v}


def name_parts(short_title: str) -> list[str]:
    """Слова названия для SearchByNameXML (без служебных): самые длинные первыми."""
    words = re.findall(r"[А-Яа-яЁё][А-Яа-яЁё\-]{2,}", short_title or "")
    return sorted({w for w in words if w.lower() not in GENERIC}, key=lambda w: -len(w))


def pick_regnum(cands: list[dict], ogrn: str) -> Optional[str]:
    hits = {c["regnum"] for c in cands if c["ogrn"] and c["ogrn"] == ogrn and c["regnum"]}
    return hits.pop() if len(hits) == 1 else None


# ------------------------------------------------------------------ сеть
def soap(method: str, body: str, retries: int = 3) -> str:
    from core.data import iss
    env = ('<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
           'xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">'
           f'<soap12:Body><{method} xmlns="http://web.cbr.ru/">{body}</{method}></soap12:Body></soap12:Envelope>')
    err = None
    for i in range(retries):
        time.sleep(PAUSE_S)
        try:
            r = requests.post(CBR_URL, data=env.encode("utf-8"), timeout=90, verify=iss.ca_verify(),
                              headers={"Content-Type": "application/soap+xml; charset=utf-8"})
            if r.status_code == 200:
                return r.text
            err = f"HTTP {r.status_code}"
        except requests.RequestException as e:
            err = e
        time.sleep(2 * (i + 1))
    raise RuntimeError(f"ЦБ {method}: {err}")


def iss_emitter(ticker: str) -> Optional[dict]:
    """Тикер → {inn, ogrn, title} эмитента по ISS (/securities/<t> → EMITTER_ID → /emitters/<id>)."""
    from core.data import iss
    d = {r[0]: r[2] for r in (iss.get_json(f"/securities/{ticker}", {}).get("description") or {}).get("data") or []}
    if not d.get("EMITTER_ID"):
        return None
    e = iss.get_json(f"/emitters/{d['EMITTER_ID']}", {}).get("emitter") or {}
    if not e.get("data"):
        return None
    e = dict(zip(e["columns"], e["data"][0]))
    inn, ogrn = str(e.get("INN") or "").strip(), str(e.get("OGRN") or "").strip()
    return {"inn": inn, "ogrn": ogrn, "title": e.get("SHORT_TITLE") or e.get("TITLE") or ""} if inn and ogrn else None


def find_regnum(em: dict) -> Optional[str]:
    """ОГРН эмитента → регистрационный номер кредитной организации (None — не банк)."""
    for part in name_parts(em["title"]):
        reg = pick_regnum(parse_search(soap("SearchByNameXML", f"<NamePart>{part}</NamePart>")), em["ogrn"])
        if reg and parse_short_ogrn(soap("CreditInfoByRegCodeShortXML", f"<CredorgNumber>{reg}</CredorgNumber>")) == em["ogrn"]:
            return reg
    return None


def bank_dates(regnum: str) -> list[str]:
    d102 = set(parse_dates(soap("GetDatesForF102", f"<CredprgNumber>{regnum}</CredprgNumber>")))
    d101 = set(parse_dates(soap("GetDatesForF101", f"<CredprgNumber>{regnum}</CredprgNumber>")))
    return sorted(d for d in d102 & d101 if period_of(d))


# ------------------------------------------------------------------ сборка
def save_banks(items: dict, path=None) -> None:
    """Перечитывает файл с диска и обновляет ТОЛЬКО ключи банков (файл пишут и другие сборщики); запись атомарная."""
    from scripts import collect_issuers as ci
    path = path or ci.OUT
    doc = json.loads(path.read_text(encoding="utf-8"))
    cur = doc.get("issuers") or {}
    cur.update(items)
    doc["issuers"] = dict(sorted(cur.items(), key=lambda kv: kv[1].get("ticker") or kv[0]))
    tmp = path.with_suffix(".json.bank.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, path)


def collect_banks(issuers: dict, previous: dict, only: Optional[set] = None, log=print) -> dict:
    """Добавляет в issuers банки по формам 101/102 ЦБ; возвращает {ИНН: банк} (только затронутые).
    Кэш: период (regnum, dt) с тем же report_id не запрашивается. Сбой сети — прежние данные банка остаются."""
    from scripts import collect_issuers as ci
    shares = json.loads((ci.DATA / "tinvest_shares.json").read_text(encoding="utf-8")).get("data") or []
    groups: dict[str, dict] = {}
    for s in shares:
        t = str(s.get("ticker") or "").upper()
        if s.get("sector") != "financial" or not s.get("isin") or (only and t not in only):
            continue
        groups.setdefault(t, s)
    by_inn: dict[str, dict] = {}
    for t, s in groups.items():
        try:
            em = iss_emitter(t)
        except Exception as e:  # noqa: BLE001
            log(f"{t}: ISS — {e}")
            continue
        if not em:
            continue
        g = by_inn.setdefault(em["inn"], {"em": em, "tickers": []})
        g["tickers"].append(t)
    out = {}
    for inn, g in by_inn.items():
        old = issuers.get(inn) or (previous or {}).get(inn)
        if old and not old.get("basis"):
            continue   # у эмитента уже есть отчётность МСФО — не подменяем
        try:
            reg = (old or {}).get("cbr_regnum") or find_regnum(g["em"])
            if not reg:
                continue
            it = dict(old or {"periods": []})
            have = {p["report_id"]: p for p in it["periods"]}
            new = []
            for d in bank_dates(reg):
                rid = f"cbr:{reg}:{d}"
                if rid in have:
                    new.append(have[rid])
                    continue
                p = build_period(reg, d, soap("Data101FNewXML", f"<CredorgNumber>{reg}</CredorgNumber><Dt>{d}</Dt>"),
                                 soap("Data102FXML", f"<CredorgNumber>{reg}</CredorgNumber><dt>{d}</dt>"))
                if p:
                    new.append(p)
        except Exception as e:  # noqa: BLE001 — сбой не затирает прежнее
            log(f"{inn} {g['tickers']}: ошибка — {e}")
            continue
        if not new:
            continue
        tickers = sorted(set(g["tickers"]) | set(it.get("tickers") or []))
        main = next((t for t in tickers if not t.endswith("P")), tickers[0])
        pref = next((t for t in tickers if t != main), None)
        it.update({"inn": inn, "name": ci.quote_name(g["em"]["title"]), "ticker": main, "tickers": tickers,
                   "sector": groups[main].get("sector"), "basis": BASIS, "cbr_regnum": reg,
                   "url": f"https://www.cbr.ru/banking_sector/credit/coinfo/f101/?regnum={reg}",
                   "periods": sorted(new, key=lambda p: p["end"])})
        if pref and (it.get("pref") or {}).get("ticker") != pref:
            it["pref"] = {"ticker": pref}
        it.setdefault("prices", {})
        it.setdefault("last_price", None)
        it.setdefault("last_date", None)
        try:
            ci.update_prices(it)   # цены, число акций ISS, сплиты, сверка акций
            fill_eps(it)
        except Exception as e:  # noqa: BLE001
            log(f"{main}: цены не обновлены — {e}")
        issuers[inn] = out[inn] = it
        log(f"{main} ({reg}): " + ", ".join(f"{p['period']} {p['status']}" for p in it["periods"]))
    return out


def fill_eps(it: dict) -> None:
    """Число акций выпуска ISS (обыкновенные + привилегированные) в периоды без него; eps_basic = прибыль / акции."""
    from scripts import collect_issuers as ci
    total = (ci.iss_issue_size(it["ticker"]) or 0) / 1e6 + ((it.get("pref") or {}).get("shares_mln") or 0)
    if not total:
        return
    for p in it["periods"]:
        v = p["values"]
        if v.get("shares_mln") is None:
            v["shares_mln"] = round(total, 6)
        if v.get("eps_basic") is None and v.get("net_income_parent") is not None:
            v["eps_basic"] = round(v["net_income_parent"] / v["shares_mln"], 6)
    ci.check_shares(it, total)


def main(argv=None) -> int:
    """python -m scripts.collect_banks [--only SBER,VTBR]: только банки; чужие ключи issuers.json не трогает."""
    import argparse
    from scripts import collect_issuers as ci
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--only", help="тикеры через запятую")
    a = ap.parse_args(argv)
    only = {t.strip().upper() for t in (a.only or "").split(",") if t.strip()} or None
    prev = ci.load_previous()
    out = collect_banks({}, prev, only)
    if out:
        save_banks(out)
    print(f"Банков записано: {len(out)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
