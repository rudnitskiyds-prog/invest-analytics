"""Сборщик public/data/issuers.json: консолидированная отчётность МСФО эмитентов из ГИР БО ФНС (web/CONTRACT.md,
«Эмитенты: отчётность МСФО из ГИР БО»).

Акции — tinvest_shares.json; ISIN → ИНН — ISS; ИНН → отчёты КФО — открытый API bo.nalog.gov.ru (паузы ≥ 1 с);
страницы основных форм — по текстовому слою PDF, иначе модель по миниатюрам; значения обеих колонок — модель
deepseek-v4.1-flash (Yandex AI Studio), нормализация и проверки — здесь, в коде. Цены — закрытия ISS (TQBR).

Запуск: python -m scripts.collect_issuers [--only MTSS,LKOH] [--force] [--prices-only]
Ключ модели — env YC_LLM_API_KEY (каталог — YC_FOLDER_ID); без ключа новые отчёты не извлекаются, цены обновляются.
Сбой сети или модели у эмитента — его прежние данные остаются.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import functools
import io
import json
import math
import os
import re
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Optional

import requests

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
OUT = DATA / "issuers.json"
GIR = "https://bo.nalog.gov.ru"
GIR_PAUSE_S = 1.1
LLM_URL = "https://llm.api.cloud.yandex.net/v1/chat/completions"
LLM_MODEL = "deepseek-v4.1-flash"
SOURCE = "ГИР БО ФНС (bo.nalog.gov.ru), консолидированная отчётность МСФО"
BUDGET_S = int(os.environ.get("ISSUERS_BUDGET_S", 20 * 60))   # на извлечение новых отчётов за запуск
MONTHS = {"THREE_MONTHS": 3, "SIX_MONTHS": 6, "NINE_MONTHS": 9, "TWELVE_MONTHS": 12}
MAX_PAGES = 14
MAX_UNZIPPED = 300 * 1024 * 1024   # суммарный размер распакованного архива отчёта
FAIL_RETRY_DAYS = 7                 # отчёт, по которому модель ничего не вернула, повторно — не чаще раза в неделю

VALUE_FIELDS = ("revenue", "operating_profit", "net_income_total", "net_income_parent", "net_income_parent_continuing",
                "total_assets", "total_liabilities", "equity_total", "equity_parent", "intangibles", "cash", "debt", "lease",
                "lease_payments", "cfo", "capex", "depreciation", "dividends_paid", "eps_basic", "shares_mln")
BALANCE_FIELDS = ("total_assets", "total_liabilities", "equity_total", "equity_parent", "intangibles", "cash", "debt",
                  "lease")
POSITIVE = ("dividends_paid", "capex", "lease_payments", "depreciation")
UNIT = {"руб": 1e-6, "тыс": 1e-3, "млн": 1.0, "млрд": 1e3}

PROMPT = """На изображениях — страницы консолидированной финансовой отчётности по МСФО (отчёт о финансовом положении, \
о прибыли или убытке, о совокупном доходе, о движении денежных средств, об изменениях капитала). У таблиц две \
колонки значений: отчётный период и сравнительный период. Извлеки значения ОБЕИХ колонок и верни ТОЛЬКО JSON без \
пояснений:
{"unit":"руб|тыс|млн|млрд","currency":"RUB|USD|…","shares_unit":"шт|тыс|млн","columns":[<текущий>,<сравнительный>]}
где каждая колонка:
{"flow_end":"YYYY-MM-DD","flow_months":12|9|6|3,"balance_end":"YYYY-MM-DD","revenue":,"operating_profit":,\
"net_income_total":,"net_income_parent":,"net_income_parent_continuing":,"total_assets":,"total_liabilities":,\
"equity_total":,"equity_parent":,"goodwill":,"intangibles_other":,"cash":,"debt_long":,"debt_short":,"lease_long":,"lease_short":,"lease_payments":,\
"lease_interest_paid":,"cfo":,"capex":,"depreciation":,"eps_basic":,"eps_basic_continuing":,"shares_weighted":,\
"dividends_paid":}
Правила:
- flow_end и flow_months — конец и длина периода отчёта о прибылях и ДДС этой колонки (нарастающим итогом с начала \
года, не отдельный квартал); balance_end — дата колонки отчёта о финансовом положении (у промежуточной отчётности \
сравнительная колонка баланса — на 31 декабря прошлого года).
- Числа — как в отчёте, в единицах отчёта (unit); скобки — отрицательное число. eps_basic — базовая прибыль на \
обыкновенную акцию в рублях ИТОГО (продолжающаяся и прекращённая деятельность), eps_basic_continuing — от \
продолжающейся деятельности (если прекращённой нет — равна eps_basic). shares_weighted — средневзвешенное число \
акций в обращении (в shares_unit), на которое рассчитана прибыль на акцию: обыкновенные, а если у привилегированных \
та же прибыль на акцию — обыкновенные + привилегированные; если не указано на страницах — null.
- debt_* — только кредиты, займы, облигации (долговые обязательства), БЕЗ аренды и БЕЗ средств клиентов банка \
(депозиты, текущие счета); если таких строк нет — 0. lease_* — обязательства по аренде; если нет — 0.
- lease_payments — погашение основной суммы обязательств по аренде из ДДС; lease_interest_paid — проценты по аренде, \
только если в ДДС показаны отдельной строкой, иначе null.
- capex — приобретение основных средств и нематериальных активов (ДДС). depreciation — вся амортизация: основных \
средств, нематериальных активов и активов в форме права пользования (обычно корректировки в ДДС или строка ОПиУ); \
если она разбита на несколько строк (ОС, права пользования, НМА) — сложи их.
- dividends_paid — дивиденды, выплаченные акционерам компании (ДДС, финансовая деятельность).
- operating_profit — операционная прибыль (прибыль от операционной деятельности); revenue — выручка.
- net_income_parent — прибыль, приходящаяся на акционеров материнской компании; net_income_parent_continuing — то же \
от продолжающейся деятельности: если в отчёте есть прибыль от прекращённой деятельности, вычти долю акционеров \
материнской компании в ней из net_income_parent; если прекращённой деятельности нет — равна net_income_parent.
- goodwill — гудвилл (баланс); intangibles_other — нематериальные активы кроме гудвилла (если гудвилл показан \
вместе с НМА одной строкой — положи её в goodwill, а intangibles_other = 0); нет таких строк — 0.
- total_liabilities — итого обязательства; если итоговой строки нет — сумма долгосрочных и краткосрочных.
- Если показателя нет — null. Не выдумывай и не пересчитывай."""

PAGES_PROMPT = """На изображениях — первые страницы финансовой отчётности (номер страницы файла подписан перед \
каждой картинкой). Найди страницы ОСНОВНЫХ ФОРМ консолидированной отчётности: отчёт о финансовом положении (баланс), \
отчёт о прибыли или убытке (и совокупном доходе), отчёт о движении денежных средств (все его страницы), отчёт об \
изменениях капитала. Не оглавление и не примечания. Верни ТОЛЬКО JSON: {"pages":[номера страниц файла]}"""


# ------------------------------------------------------------------ чистые функции: разбор, нормализация, проверки
def parse_llm_json(text: str) -> Optional[dict]:
    """Первый JSON-объект из ответа модели (допускает обёртку ```json … ```); не разобрался — None."""
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return None
    try:
        x = json.loads(m.group(0))
    except ValueError:
        return None
    return x if isinstance(x, dict) else None


def _f(x) -> Optional[float]:
    if isinstance(x, bool) or x is None:
        return None
    if isinstance(x, str):
        s = x.replace(" ", "").replace(" ", "").replace(",", ".")
        neg = s.startswith("(") and s.endswith(")")
        try:
            v = float(s.strip("()"))
        except ValueError:
            return None
        return -v if neg else v
    return float(x) if isinstance(x, (int, float)) else None


def _sum0(a, b) -> Optional[float]:
    """Сумма долгосрочной и краткосрочной части: нет обеих — None, одной — считается нулём."""
    return None if a is None and b is None else (a or 0.0) + (b or 0.0)


def unit_mult(unit) -> Optional[float]:
    u = str(unit or "").strip().lower()
    for k, m in UNIT.items():
        if u.startswith(k):
            return m
    return None


SHARES_FIX_MAX = 0.15   # до этой доли расхождения ЧП/акции с EPS число акций пересчитывается из EPS


def eps_tol(eps: float) -> float:
    """Допуск сверки прибыли на акцию: 5 % или копейка (EPS в отчёте округлена до копеек)."""
    return max(abs(eps) * 0.05, 0.011)


def normalize_column(col: dict, unit, shares_unit) -> dict:
    """Колонка ответа модели → values контракта: млн руб. (EPS — руб., shares_mln — млн шт.), знаки потоков из POSITIVE
    положительные, долг и аренда — долг. + кратк., выплаты по аренде — основная сумма + проценты (если отдельно),
    shares_mln пусто → net_income_parent / eps_basic (shares_derived). Неизвестная единица — все суммы None."""
    m = unit_mult(unit)
    g = {k: _f(v) for k, v in (col or {}).items()}
    money = lambda x: None if x is None or m is None else round(x * m, 3)  # noqa: E731
    v = {k: money(g.get(k)) for k in ("revenue", "operating_profit", "net_income_total", "net_income_parent",
                                      "net_income_parent_continuing", "total_assets", "total_liabilities",
                                      "equity_total", "equity_parent", "cash", "cfo", "capex", "depreciation",
                                      "dividends_paid")}
    v["intangibles"] = money(_sum0(g.get("goodwill"), g.get("intangibles_other")))   # НМА + гудвилл (для P/B)
    v["debt"] = money(_sum0(g.get("debt_long"), g.get("debt_short")))
    v["lease"] = money(_sum0(g.get("lease_long"), g.get("lease_short")))
    lp, li = g.get("lease_payments"), g.get("lease_interest_paid")
    if lp is None and v["lease"] == 0:
        lp = 0.0   # аренды нет — платежей нет; иначе EBITDA и FCF пропали бы
    v["lease_payments"] = None if lp is None else money(abs(lp) + abs(li or 0.0))
    for k in POSITIVE:
        if v[k] is not None:
            v[k] = abs(v[k])
    if v["net_income_parent_continuing"] is None:
        v["net_income_parent_continuing"] = v["net_income_parent"]
    v["eps_basic"] = g.get("eps_basic")
    eps_c = g.get("eps_basic_continuing")
    sm = 1e-6 if str(shares_unit or "").strip().lower().startswith("шт") else unit_mult(shares_unit) if shares_unit else None
    sh = g.get("shares_weighted")
    # shares_unit: шт → 1e-6, тыс → 1e-3, млн → 1 (те же множители, что у денег)
    v["shares_mln"] = None if sh is None or sh <= 0 or sm is None else round(sh * sm, 6)
    v["shares_derived"] = False
    ni, eps, sh_mln = v["net_income_parent"], v["eps_basic"], v["shares_mln"]
    # EPS отчёта главнее числа акций, если расхождение умеренное (модель взяла только обыкновенные — Татнефть 7 %,
    # или выпущенные вместо средневзвешенных); большее — ошибка извлечения: число остаётся, check_values ставит review
    if sh_mln and ni and eps and eps_tol(eps) < abs(ni / sh_mln - eps) <= abs(eps) * SHARES_FIX_MAX:
        v["shares_mln"] = None
    if v["shares_mln"] is None and v["net_income_parent"] and v["eps_basic"]:
        s = v["net_income_parent"] / v["eps_basic"]
        v["shares_mln"], v["shares_derived"] = (round(s, 6), True) if s > 0 else (None, False)
    out = {k: v.get(k) for k in VALUE_FIELDS} | {"shares_derived": v["shares_derived"]}
    if eps_c is not None and v["eps_basic"] is not None and eps_c != v["eps_basic"]:
        out["_eps_continuing"] = eps_c   # только для проверки, в файл не попадает
    return out


FLOW_MONEY = tuple(k for k in VALUE_FIELDS if k not in BALANCE_FIELDS and k != "shares_mln")   # потоки и EPS — по среднему курсу
CCY_WORDS = {"USD": "USD", "ДОЛЛ": "USD", "$": "USD", "EUR": "EUR", "ЕВРО": "EUR", "€": "EUR",
             "CNY": "CNY", "ЮАН": "CNY", "RMB": "CNY"}


def ccy_code(raw) -> Optional[str]:
    """'USD', 'долл. США' → 'USD'; рубль → 'RUB'; неизвестная валюта → None."""
    t = str(raw or "RUB").strip().upper()
    if t in ("RUB", "РУБ", "RUR") or t.startswith("РУБ"):
        return "RUB"
    return next((c for w, c in CCY_WORDS.items() if w in t), None)


@functools.lru_cache(maxsize=8)
def _fx_series(code: str):
    from core.data import cbr
    return cbr.currency_rate(code, "2019-01-01")


def fx_rates(code: str, start: str, end: str, balance_end: str) -> tuple[float, float]:
    """(средний курс ЦБ за период start..end, курс ЦБ на balance_end), руб. за единицу валюты."""
    s = _fx_series(code)
    avg = float(s.loc[start:end].mean()) if len(s.loc[start:end]) else float(s.loc[:end].iloc[-1])
    return avg, float(s.loc[:balance_end].iloc[-1])


def period_start(end: str, months: int) -> str:
    d = dt.date.fromisoformat(str(end))
    m = d.year * 12 + d.month - 1 - months
    return dt.date(m // 12, m % 12 + 1, 1).isoformat()


def convert_values(v: dict, avg: float, bal: float) -> dict:
    """Суммы валюты отчёта → руб.: баланс по курсу на дату баланса, потоки и EPS — по среднему за период."""
    out = dict(v)
    for k in BALANCE_FIELDS:
        out[k] = None if v.get(k) is None else round(v[k] * bal, 3)
    for k in FLOW_MONEY:
        out[k] = None if v.get(k) is None else round(v[k] * avg, 6 if k == "eps_basic" else 3)
    return out


def fix_stored_currency(it: dict) -> int:
    """Одноразово для записей, собранных до пересчёта валют: суммы лежат в валюте отчёта как «млн руб.»,
    период на проверке с пометкой «валюта отчёта USD, не RUB». Пересчитывает по курсам ЦБ и снимает пометку."""
    n = 0
    for p in it["periods"]:
        bad = next((i for i in p["issues"] if i.startswith("валюта отчёта") and "не RUB" in i), None)
        ccy = ccy_code(bad.split()[2].rstrip(",")) if bad else None
        if not bad or ccy in ("RUB", None) or not p.get("end") or p.get("fx"):
            continue
        avg, bal = fx_rates(ccy, period_start(p["end"], p["months"]), p["end"], p["end"])
        p["values"] = convert_values(p["values"], avg, bal)
        p["fx"] = {"currency": ccy, "avg": round(avg, 4), "end": round(bal, 4)}
        p["issues"] = [i for i in p["issues"] if i != bad]
        p["status"] = "review" if p["issues"] else "ok"
        n += 1
    return n


def period_key(end: str, months: int) -> Optional[str]:
    """'2025' (12 мес. до 31.12), '2026-H1', '2025-9M', '2026-Q1'; нестандартный период — None."""
    try:
        d = dt.date.fromisoformat(str(end))
    except ValueError:
        return None
    suffix = {12: "", 9: "-9M", 6: "-H1", 3: "-Q1"}.get(months)
    if suffix is None or d.month != {12: 12, 9: 9, 6: 6, 3: 3}[months]:
        return None
    return f"{d.year}{suffix}"


def check_values(v: dict) -> list[str]:
    """Проверки 1–2 контракта: активы = обязательства + капитал (±0,1 %), ЧП акционеров / акции ≈ EPS (±5 %)."""
    issues = []
    a, l, e = v.get("total_assets"), v.get("total_liabilities"), v.get("equity_total")
    if a is not None and l is not None and e is not None and abs(a - l - e) > max(abs(a) * 0.001, 0.5):
        issues.append(f"баланс не сходится: активы {a:,.0f} ≠ обязательства {l:,.0f} + капитал {e:,.0f} млн руб.")
    sh = v.get("shares_mln")
    tol = eps_tol
    ni, eps = v.get("net_income_parent"), v.get("eps_basic")
    if not v.get("shares_derived") and ni is not None and sh and eps and abs(ni / sh - eps) > tol(eps):
        issues.append(f"прибыль на акцию не сходится: {ni / sh:.2f} по прибыли и числу акций против EPS {eps:.2f} руб.")
    # есть прекращённая деятельность: прибыль от продолжающейся / акции ≈ EPS продолжающейся (ловит перепутанные строки)
    ni_c, eps_c = v.get("net_income_parent_continuing"), v.get("_eps_continuing")
    if ni_c is not None and sh and eps_c and abs(ni_c / sh - eps_c) > tol(eps_c):
        issues.append(f"прибыль от продолжающейся деятельности на акцию {ni_c / sh:.2f} ≠ EPS {eps_c:.2f} руб.")
    return issues


def report_periods(x: dict, report_key: str, report_id) -> list[dict]:
    """Ответ модели по одному отчёту → периоды контракта (свой период и сравнительный).
    Сравнительная колонка промежуточного отчёта: баланс — на 31.12 прошлого года, поэтому в период «тот же срок
    прошлого года» идут только потоки, а этот баланс кладётся в _prior_balance периода самого отчёта (для проверки 3
    в merge_periods; в файл не попадает)."""
    cols = [c for c in (x or {}).get("columns") or [] if isinstance(c, dict)][:2]
    cur_issues = []
    ccy = ccy_code(x.get("currency"))
    if ccy is None:
        cur_issues.append(f"валюта отчёта {x.get('currency')} не распознана")
    if unit_mult(x.get("unit")) is None:
        cur_issues.append(f"неизвестная единица измерения: {x.get('unit')}")
    out = []
    for i, c in enumerate(cols):
        months = int(_f(c.get("flow_months")) or 0)
        key = period_key(c.get("flow_end"), months)
        if key is None:
            if i == 0:
                out.append({"period": report_key, "end": None, "months": months_of(report_key), "report_id": report_id,
                            "from": report_key, "status": "review",
                            "issues": [f"не распознан период колонки: {c.get('flow_end')}, {c.get('flow_months')} мес."],
                            "values": {k: None for k in VALUE_FIELDS} | {"shares_derived": False}})
            continue
        v = normalize_column(c, x.get("unit"), x.get("shares_unit"))
        fx = None
        if ccy not in ("RUB", None):
            try:
                avg, bal = fx_rates(ccy, period_start(c.get("flow_end"), months), str(c.get("flow_end")),
                                    str(c.get("balance_end") or c.get("flow_end")))
                v = convert_values(v, avg, bal)
                fx = {"currency": ccy, "avg": round(avg, 4), "end": round(bal, 4)}
            except Exception as e:  # noqa: BLE001 — нет курса ЦБ: период на проверку, цифры в валюте отчёта
                cur_issues = [i for i in cur_issues if not i.startswith("валюта")] + [f"валюта отчёта {ccy}: курс ЦБ не получен ({e})"]
        prior_balance = None
        if str(c.get("balance_end")) != str(c.get("flow_end")):
            prior_balance = {k: v[k] for k in BALANCE_FIELDS} | {"end": c.get("balance_end")}
            for k in BALANCE_FIELDS:
                v[k] = None
        issues = cur_issues + check_values(v)
        v.pop("_eps_continuing", None)
        if i == 0 and key != report_key:
            issues.append(f"период колонки {key} не совпадает с периодом отчёта {report_key}")
        p = {"period": key, "end": str(c.get("flow_end")), "months": months, "report_id": report_id,
             "from": report_key, "status": "review" if issues else "ok", "issues": issues, "values": v}
        if fx:
            p["fx"] = fx   # значения пересчитаны в рубли; курсы — для проверки и подписи на сайте
        out.append(p)
        if prior_balance and out:
            out[0]["_prior_balance"] = prior_balance   # проверка 3 относится к самому промежуточному отчёту
    return out


def months_of(key: str) -> int:
    return {"-H1": 6, "-9M": 9, "-Q1": 3}.get(key[4:], 12)


def merge_periods(old: list[dict], new: list[dict]) -> list[dict]:
    """Периоды эмитента: сверенный вручную по PDF (verified) важнее всего, затем МСФО важнее РСБУ банков (report_id cbr:), затем проверенный (ok) важнее сомнительного, затем свой отчёт (from == period) важнее сравнительной колонки, затем более новый отчёт.
    Затем проверка 3: баланс на 31.12 из сравнительной колонки промежуточного отчёта против годового (активы ±0,5 %)."""
    best: dict[str, dict] = {}
    for p in [*old, *new]:
        q = best.get(p["period"])
        rank = lambda r: (bool(r.get("verified")), not str(r.get("report_id")).startswith("cbr:"), r["status"] == "ok", r["from"] == r["period"], str(r["from"]))  # noqa: E731
        if q is None or rank(p) >= rank(q):
            best[p["period"]] = p
    periods = sorted(best.values(), key=lambda p: (p["end"] or "", p["period"]))
    by_end = {p["end"]: p for p in periods if p["months"] == 12 and p["status"] == "ok"}
    for p in periods:
        pb = p.pop("_prior_balance", None)
        if not pb:
            continue
        annual = by_end.get(str(pb.get("end")))
        a1 = (annual or {}).get("values", {}).get("total_assets")
        a2 = pb.get("total_assets")
        if a1 and a2 is not None and abs(a2 - a1) > abs(a1) * 0.005:
            p["issues"] = [*p["issues"], f"активы на {pb['end']} в сравнительной колонке {a2:,.0f} ≠ годовой отчёт "
                                         f"{a1:,.0f} млн руб."]
            p["status"] = "review"
    return periods


def find_form_pages(doc) -> Optional[list[int]]:
    """Номера страниц (0-based) основных форм по текстовому слою: заголовок формы в начале страницы и много чисел,
    до начала примечаний; ±1 страница запаса. Нет баланса, ОПиУ или ДДС — None (тогда спросить модель)."""
    titles = {"bs": r"ФИНАНСОВОМ\s+ПОЛОЖЕНИИ|БУХГАЛТЕРСКИЙ\s+БАЛАНС",
              "pl": r"ПРИБЫЛ\w*\s+(?:И|ИЛИ)\s+УБЫТК|СОВОКУПНОМ\s+ДОХОДЕ|ФИНАНСОВЫХ\s+РЕЗУЛЬТАТАХ",
              "cf": r"ДВИЖЕНИИ\s+ДЕНЕЖНЫХ"}
    found: dict[str, list[int]] = {}
    for i in range(min(len(doc), 60)):
        text = doc[i].get_text()
        head = re.sub(r"\s+", " ", text[:600]).upper()
        if re.search(r"ПРИМЕЧАНИЯ\s+К\s+\S*\s*(?:\S+\s+){0,3}(?:ФИНАНСОВОЙ|ОТЧЕТНОСТИ|ОТЧЁТНОСТИ)", head) and found:
            break   # начались примечания
        if "СОДЕРЖАНИЕ" in head or "ОГЛАВЛЕНИЕ" in head or len(re.findall(r"\d", text)) < 100:
            continue
        for k, rx in titles.items():
            if re.search(rx, head):
                found.setdefault(k, []).append(i)
    if not all(k in found for k in titles):
        return None
    pages = [p for ps in found.values() for p in ps]
    lo, hi = max(min(pages) - 1, 0), min(max(pages) + 1, len(doc) - 1)
    return list(range(lo, hi + 1))[:MAX_PAGES]


def pages_with_margin(pages: list[int], n: int) -> list[int]:
    """Страницы модели (1-based) → 0-based с запасом ±1 страница, по возрастанию, не больше MAX_PAGES."""
    s = {q for p in pages if isinstance(p, int) and 1 <= p <= n for q in (p - 2, p - 1, p) if 0 <= q < n}
    return sorted(s)[:MAX_PAGES]


def price_on(closes: list[tuple[str, float]], day: str) -> Optional[float]:
    """Последнее закрытие не позже day (closes — [(дата ISO, цена)] по возрастанию)."""
    v = None
    for d, c in closes:
        if d > day:
            break
        v = c
    return v


def quote_name(s: str) -> str:
    return re.sub(r'"([^"]*)"', r"«\1»", (s or "").strip())


# ------------------------------------------------------------------ сеть
_gir = requests.Session()
_gir.headers.update({"User-Agent": "Mozilla/5.0 (FinServ research; +https://github.com)"})
_last_gir = [0.0]


def gir(method: str, path: str, retries: int = 3, **kw) -> requests.Response:
    """Запрос к ГИР БО: пауза ≥ 1 с между запросами, повтор при сбое."""
    err = None
    for attempt in range(retries):
        wait = _last_gir[0] + GIR_PAUSE_S - time.time()
        if wait > 0:
            time.sleep(wait)
        try:
            r = _gir.request(method, GIR + path, timeout=120, **kw)
            _last_gir[0] = time.time()
            if r.status_code == 200:
                return r
            err = f"HTTP {r.status_code}"
        except requests.RequestException as e:
            _last_gir[0] = time.time()
            err = e
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"ГИР БО {path}: {err}")


def gir_org(inn: str) -> Optional[dict]:
    c = gir("GET", "/advanced-search/organizations/search", params={"query": inn, "page": 0}).json().get("content") or []
    c = [x for x in c if re.sub(r"\D", "", str(x.get("inn"))) == inn] or c[:1]
    return c[0] if c else None


def gir_reports(gir_id: int) -> list[dict]:
    """[{year, type, months, report_id}] — КФО организации, раскрытые в ГИР БО."""
    out = []
    for x in gir("GET", f"/nbo/organizations/{gir_id}/kfo").json() or []:
        for t, info in (x.get("periodTypes") or {}).items():
            rid = ((info or {}).get("disclosed") or {}).get("id")
            if rid and t in MONTHS:
                out.append({"year": int(x["period"]), "type": t, "months": MONTHS[t], "report_id": rid})
    return out


def report_key_of(r: dict) -> str:
    return str(r["year"]) + {12: "", 9: "-9M", 6: "-H1", 3: "-Q1"}[r["months"]]


def gir_pdf(inn: str, r: dict, tmp: Path) -> Optional[Path]:
    """PDF отчёта: zip ГИР БО (внутри — PDF или вложенные zip с PDF); английская версия — только если другой нет.
    Годовой отчёт лежит в «файлах отчётности», промежуточный — в файле с аудиторским заключением (includeKfoAz)."""
    body = {"inn": inn, "periods": [{"period": r["year"], "periodTypes": [
        {"periodType": r["type"], "includeReportFiles": True, "includeKfoAz": True}]}]}
    z = zipfile.ZipFile(io.BytesIO(gir("POST", "/download/kfo", json=body).content))
    pdfs = []
    if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:   # zip-бомба или чужой файл: не распаковываем
        raise RuntimeError("ГИР БО: архив отчёта слишком большой")
    for i in z.infolist():
        data = z.read(i)
        if i.filename.lower().endswith(".zip"):
            inner = zipfile.ZipFile(io.BytesIO(data))
            pdfs += [(j.filename, inner.read(j)) for j in inner.infolist() if j.filename.lower().endswith(".pdf")]
        elif i.filename.lower().endswith(".pdf"):
            pdfs.append((i.filename, data))
    if not pdfs:
        return None
    pdfs.sort(key=lambda p: bool(re.search(r"ENG|english", p[0], re.I)))
    path = tmp / f"{inn}_{r['report_id']}.pdf"
    path.write_bytes(pdfs[0][1])
    return path


def paid_llm_enabled() -> bool:
    """Платная модель Yandex включается только явно: ключ И FINSERV_ALLOW_PAID_LLM=1 (в расписании сборщика не задаётся)."""
    return bool(os.environ.get("YC_LLM_API_KEY", "").strip()) and os.environ.get("FINSERV_ALLOW_PAID_LLM") == "1"


def llm(content: list, max_tokens: int = 3000) -> Optional[dict]:
    if not paid_llm_enabled():
        raise RuntimeError("платная модель выключена: нужны YC_LLM_API_KEY и FINSERV_ALLOW_PAID_LLM=1")
    key = os.environ.get("YC_LLM_API_KEY", "").strip()
    folder = os.environ.get("YC_FOLDER_ID", "").strip()
    if not key or not folder:
        raise RuntimeError("модель: не заданы YC_LLM_API_KEY и YC_FOLDER_ID")
    err = None
    for attempt in range(3):
        try:
            r = requests.post(LLM_URL, timeout=300,
                              headers={"Authorization": f"Api-Key {key}", "OpenAI-Project": folder},
                              json={"model": f"gpt://{folder}/{LLM_MODEL}", "temperature": 0, "max_tokens": max_tokens,
                                    "reasoning_effort": "none", "messages": [{"role": "user", "content": content}]})
            if r.status_code == 200:
                return parse_llm_json(r.json()["choices"][0]["message"].get("content") or "")
            err = f"HTTP {r.status_code}: {r.text[:200]}"
        except (requests.RequestException, KeyError, ValueError) as e:
            err = e
        time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"модель: {err}")


def _img(page, dpi: int, quality: int = 80) -> dict:
    b = base64.b64encode(page.get_pixmap(dpi=dpi).tobytes("jpeg", jpg_quality=quality)).decode()
    return {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + b}}


def extract(pdf: Path) -> tuple[Optional[dict], str]:
    """Страницы форм (текст или модель по миниатюрам) → ответ модели по значениям. (JSON | None, как нашли страницы)."""
    import pymupdf
    doc = pymupdf.open(pdf)
    pages, how = find_form_pages(doc), "текст"
    if pages is None:
        how = "модель"
        content = [{"type": "text", "text": PAGES_PROMPT}]
        for i in range(min(len(doc), 25)):
            content += [{"type": "text", "text": f"Страница {i + 1}:"}, _img(doc[i], 45, 60)]
        ans = llm(content, 300) or {}
        pages = pages_with_margin([int(p) for p in ans.get("pages") or [] if _f(p) is not None], len(doc))
    if not pages:
        return None, how
    content = [{"type": "text", "text": PROMPT}] + [_img(doc[i], 110) for i in pages]
    return llm(content), how


def iss_inn(isin: str) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """ISIN → (ИНН, тип бумаги, эмитент) по ISS /securities?q=."""
    from core.config import TTL_REFERENCE
    from core.data import iss
    df = iss.block(iss.get_json("/securities", {"q": isin, "limit": 20,
                                                "securities.columns": "secid,isin,emitent_inn,type,emitent_title"},
                                ttl=TTL_REFERENCE), "securities")
    df = df[df["isin"] == isin] if not df.empty and "isin" in df.columns else df
    if df.empty:
        return None, None, None
    r = df.iloc[0]
    inn = str(r.get("emitent_inn") or "").strip() or None
    return inn, r.get("type"), r.get("emitent_title")


def iss_issue_size(ticker: str) -> Optional[float]:
    """Число выпущенных акций (ISS ISSUESIZE, режим TQBR)."""
    from core.data import iss
    rows = (iss.get_json(f"/engines/stock/markets/shares/boards/TQBR/securities/{ticker}",
                         {"securities.columns": "SECID,ISSUESIZE"}).get("securities") or {}).get("data") or []
    v = _f(rows[0][1]) if rows else None
    return v if v and v > 0 else None


def iss_closes(ticker: str, start: str) -> list[tuple[str, float]]:
    from core.data import iss
    c = iss.candles(ticker, start, None, "D", "stock", "shares", "TQBR")
    return [] if c.empty else [(d.date().isoformat(), float(v)) for d, v in c["close"].items() if v and v > 0]


# ------------------------------------------------------------------ сборка
def load_previous() -> dict:
    try:
        text = OUT.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    # испорченный файл не затираем пустым: падаем, прежние извлечения остаются в git
    return json.loads(text).get("issuers") or {}


# Банки: «выручка» в отчётах определяется по-разному (процентные, операционные, чистые доходы), а заёмные средства — часть
# обычной работы банка, а не долг. Выручку, операционную прибыль, долг и капзатраты банков не храним: ни EBITDA, ни чистый
# долг, ни FCF по ним не считаются. Остаются прибыль, активы, капитал, ROE, P/E.
BANK_INNS = {"0274062111", "2536020789", "2540283195", "4401116480", "5836900162", "7702021163", "7702045051", "7702070139",
             "7707083893", "7718011918", "7729355614", "7734202860", "7831000027"}
# Уралсиб, Приморье, Т-Технологии, Совкомбанк, Кузнецкий, Авангард, МТС-Банк, ВТБ, Сбербанк, РДБ, ДОМ.РФ, МКБ, БСПБ
BANK_SKIP = ("revenue", "operating_profit", "debt", "capex")
INSURER_INNS = {"7707067683", "7725497022"}   # Росгосстрах, Ренессанс
INSURER_SKIP = ("operating_profit", "depreciation")   # строк в отчёте нет: из них получалась бы ложная EBITDA


def drop_bank_fields(issuers: dict) -> None:
    for inns, skip in ((BANK_INNS, BANK_SKIP), (INSURER_INNS, INSURER_SKIP)):
        for inn in inns & issuers.keys():
            for p in issuers[inn].get("periods") or []:
                for f in skip:
                    p.get("values", {}).pop(f, None)


def save(issuers: dict) -> None:
    """Пишет снимок запуска поверх файла: записи, которых в снимке нет, остаются как на диске."""
    try:
        disk = json.loads(OUT.read_text(encoding="utf-8")).get("issuers") or {}
    except (FileNotFoundError, ValueError):
        disk = {}
    issuers = disk | issuers   # снимок запуска новее диска (в т.ч. цены у эмитентов с сайтов и банков); ключи только с диска сохраняются
    drop_bank_fields(issuers)
    doc = {"updated": dt.date.today().isoformat(), "source": SOURCE, "unit": "млн руб.",
           "issuers": dict(sorted(issuers.items(), key=lambda kv: kv[1].get("ticker") or kv[0]))}
    if len(doc["issuers"]) < 0.9 * len(disk):   # потеря записей — сбой, прежний файл не затираем
        raise RuntimeError(f"эмитентов стало {len(doc['issuers'])} вместо {len(disk)} — файл не записан")
    tmp = OUT.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, OUT)


def adjust_splits(it: dict, splits, iss_mln: Optional[float]) -> None:
    """Период, закончившийся до сплита/консолидации, мог быть опубликован в старых акциях (годовой отчёт до сплита)
    или в новых (сравнительная колонка свежего отчёта). Выбираем множитель из {1, after/before}, при котором число
    акций ближе к выпуску ISS; тогда shares × k, EPS / k. Идемпотентно: применённый множитель хранится в split_k.
    splits — [(дата сплита, before, after)]."""
    if not iss_mln:
        return
    ends = [p["end"] for p in it["periods"] if p.get("end")]
    recent = (dt.date.fromisoformat(max(ends)) - dt.timedelta(days=730)).isoformat() if ends else ""
    for p in it["periods"]:
        v = p["values"]
        sh = v.get("shares_mln")
        k_all = 1.0
        for d, b, a in splits:
            if p.get("end") and p["end"] < d:
                k_all *= a / b
        if not sh or k_all == 1.0:
            continue
        done = p.get("split_k") or 1.0
        base = sh / done                                   # число акций как в отчёте
        k = k_all if abs(math.log(base * k_all / iss_mln)) < abs(math.log(base / iss_mln)) else 1.0
        if abs(k - done) < 1e-9:
            continue
        v["shares_mln"] = round(base * k, 6)
        if v.get("eps_basic") is not None:
            v["eps_basic"] = round(v["eps_basic"] * done / k, 6)
        p["split_k"] = k


def _confirm_eps_by_issue(p: dict, iss_mln: float) -> None:
    """Период с несходимостью «прибыль / акции ≠ EPS»: если число акций, пересчитанное из прибыли и EPS (при ошибке
    масштаба EPS ×10^±3 — тоже), близко к выпуску в ISS (0,6–1,05: средневзвешенное лишь немного меньше выпущенного),
    то ошибся порядок или округление модели, а не отчёт: берём производное число акций, пометка снимается.
    Независимая проверка — ISS, а не те же числа модели; вне окна период остаётся на проверке."""
    v = p["values"]
    ni, eps = v.get("net_income_parent"), v.get("eps_basic")
    if not ni or not eps or not any(i.startswith("прибыль на акцию не сходится") for i in p["issues"]):
        return
    for k in (1.0, 1e3, 1e-3):
        sh = ni / (eps * k)
        if sh > 0 and 0.6 <= sh / iss_mln <= 1.05:
            v["eps_basic"], v["shares_mln"], v["shares_derived"] = round(eps * k, 6), round(sh, 6), True
            p["issues"] = [i for i in p["issues"] if not i.startswith("прибыль на акцию не сходится")]
            return


def check_shares(it: dict, iss_mln: Optional[float]) -> None:
    """Сверка числа акций из отчёта с выпуском в ISS (обыкновенные + привилегированные).
    ≈×1000 — модель ошиблась в единицах EPS или акций: масштаб правится (прибыль / акции = EPS сохраняется);
    больше 1,3 или меньше 0,15 — период на проверку. Выкуп, казначейские акции и допэмиссия дают 0,15–1,3."""
    if not iss_mln or it.get("pref_only"):   # торгуются только префы (ОМЗ, Транснефть): их выпуск не сравним с числом акций
        return
    ends = [p["end"] for p in it["periods"] if p.get("end")]
    recent = (dt.date.fromisoformat(max(ends)) - dt.timedelta(days=730)).isoformat() if ends else ""
    for p in it["periods"]:
        v = p["values"]
        sh = v.get("shares_mln")
        if not sh or p.get("verified"):   # verified — число акций сверено с PDF вручную; выпуск ISS позже мог измениться (сплит)
            continue
        r = sh / iss_mln
        k = 1e-3 if 500 < r < 2000 else 1e3 if 1 / 2000 < r < 1 / 500 else None
        if k:
            v["shares_mln"] = round(sh * k, 6)
            if v.get("eps_basic") is not None:
                v["eps_basic"] = round(v["eps_basic"] / k, 6)
            r *= k
        _confirm_eps_by_issue(p, iss_mln)
        sh = v.get("shares_mln") or sh
        r = sh / iss_mln
        p["issues"] = [i for i in p["issues"] if not i.startswith("число акций ")]   # пересчёт: прежняя пометка устарела
        # старые годы с нынешним выпуском не сравниваем: выкуп, допэмиссии и сплиты меняют число акций (проверка EPS остаётся)
        if (p.get("end") or "") >= recent and not 0.15 <= r <= 1.3:
            p["issues"].append(f"число акций {v['shares_mln']:,.3f} млн не согласуется с выпуском в ISS {iss_mln:,.3f} млн")
        p["status"] = "review" if p["issues"] else "ok"


def update_prices(it: dict) -> None:
    ends = sorted({p["end"] for p in it["periods"] if p.get("end")})
    if not ends:
        return
    start = (dt.date.fromisoformat(ends[0]) - dt.timedelta(days=20)).isoformat()
    closes = iss_closes(it["ticker"], start)
    if not closes:
        return
    # прежние тикеры (YNDX→YDEX, FIVE→X5): бумаги конвертированы 1:1, цены склеиваем; на общие даты — новый тикер
    old = {}
    for t in it.get("prev_tickers") or []:
        old.update(dict(iss_closes(t, start)))
    closes = sorted({**old, **dict(closes)}.items())
    it["prices"] = {e: price_on(closes, e) for e in ends}
    it["last_date"], it["last_price"] = closes[-1]
    pt = (it.get("pref") or {}).get("ticker")
    if pt:   # капитализация = обыкновенные × их цена + привилегированные × их цена
        pc = iss_closes(pt, start)
        shares = iss_issue_size(pt)
        if pc and shares:
            it["pref"] = {"ticker": pt, "shares_mln": round(shares / 1e6, 6),
                          "prices": {e: price_on(pc, e) for e in ends}, "last_price": pc[-1][1]}
    from core.data import iss
    ps = (it.get("pref") or {}).get("shares_mln") or 0
    common = iss_issue_size(it["ticker"])
    total = common / 1e6 + ps if common else None
    sp = iss._all_splits()
    adjust_splits(it, [(str(r.date)[:10], float(r.before), float(r.after))
                       for r in sp[sp.secid.isin(it.get("tickers") or [it["ticker"]])].itertuples()], total)
    check_shares(it, total)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--only", help="тикеры через запятую")
    ap.add_argument("--force", action="store_true", help="извлечь заново уже извлечённые отчёты")
    ap.add_argument("--prices-only", action="store_true", help="только обновить цены")
    ap.add_argument("--ir", action="store_true", help="также искать отчёты на сайтах эмитентов (платно, вручную; ночью не нужно)")
    a = ap.parse_args(argv)
    only = {t.strip().upper() for t in (a.only or "").split(",") if t.strip()}
    prev = load_previous()
    issuers = {k: dict(v) for k, v in prev.items()}
    has_key = paid_llm_enabled()
    if not has_key and not a.prices_only:
        print("платная модель выключена (нет YC_LLM_API_KEY или FINSERV_ALLOW_PAID_LLM=1) — новые отчёты не извлекаются, обновляются только цены")

    if not a.prices_only:
        shares = json.loads((DATA / "tinvest_shares.json").read_text(encoding="utf-8")).get("data") or []
        by_inn: dict[str, dict] = {}
        for s in shares:
            t = str(s.get("ticker") or "").upper()
            if not t or not s.get("isin") or (only and t not in only):
                continue
            try:
                inn, typ, title = iss_inn(s["isin"])
            except Exception as e:  # noqa: BLE001
                print(f"{t}: ISS — {e}")
                continue
            if not inn:
                continue
            g = by_inn.setdefault(inn, {"tickers": [], "main": None, "sector": s.get("sector"), "title": title})
            g["tickers"].append(t)
            if typ == "common_share" and g["main"] is None:
                g["main"] = t
            elif typ == "preferred_share" and g.get("pref") is None:
                g["pref"] = t
        started = time.time()
        with tempfile.TemporaryDirectory(prefix="finserv_kfo_") as tmpd:
            for inn, g in by_inn.items():
                try:
                    collect_one(inn, g, issuers, has_key, a.force, started, Path(tmpd))
                    save(issuers)   # после каждого эмитента: прерванный запуск не теряет уже оплаченные извлечения
                except Exception as e:  # noqa: BLE001 — сбой эмитента не трогает прежние данные
                    print(f"{inn} {g['tickers']}: ошибка — {e}")
            if a.ir and not only:   # эмитенты без ГИР БО — отчёты с их сайтов (scripts/ir_sources.json)
                from scripts.collect_ir_reports import collect_ir
                collect_ir(issuers, prev, has_key, a.force, started, Path(tmpd), shares={s["ticker"]: s for s in shares})
            from scripts.collect_banks import collect_banks   # банки — формы 101/102 ЦБ
            collect_banks(issuers, prev, only or None)
    for inn, it in issuers.items():
        if only and not (set(it.get("tickers") or []) & only):
            continue
        try:
            update_prices(it)
        except Exception as e:  # noqa: BLE001
            print(f"{it.get('ticker')}: цены не обновлены — {e}")
    save(issuers)
    st = [p for it in issuers.values() for p in it["periods"]]
    print(f"Эмитентов: {len(issuers)}, периодов: {len(st)}, ok: {sum(p['status'] == 'ok' for p in st)}, "
          f"на проверке: {sum(p['status'] == 'review' for p in st)}")
    return 0


def recently_failed(it: dict, report_id) -> bool:
    """Отчёт, по которому нет PDF или модель ничего не вернула, не извлекаем заново каждую ночь — раз в FAIL_RETRY_DAYS."""
    d = (it.get("failed") or {}).get(str(report_id))
    return bool(d) and (dt.date.today() - dt.date.fromisoformat(d)).days < FAIL_RETRY_DAYS


def mark_failed(it: dict, report_id) -> None:
    it.setdefault("failed", {})[str(report_id)] = dt.date.today().isoformat()


def collect_one(inn: str, g: dict, issuers: dict, has_key: bool, force: bool, started: float, tmp: Path) -> None:
    org = gir_org(inn)
    if not org or not org.get("hasKfo"):
        return
    it = issuers.get(inn) or {"periods": []}
    tickers = sorted(set(g["tickers"]) | set(it.get("tickers") or []))
    it.update({"inn": inn, "name": quote_name(org.get("shortName") or g.get("title") or it.get("name") or inn),
               "ticker": g["main"] or it.get("ticker") or tickers[0], "tickers": tickers,
               "sector": g.get("sector"), "gir_id": org["id"], "url": f"{GIR}/organizations-card/{org['id']}"})
    if g["main"]:
        it.pop("pref_only", None)
    if not g["main"] and not it.get("pref"):   # торгуются только привилегированные — они и есть основной тикер (pref есть — обыкновенная не нашлась из-за сбоя)
        it["pref_only"] = True
    elif g.get("pref") and (it.get("pref") or {}).get("ticker") != g["pref"]:
        it["pref"] = {"ticker": g["pref"]}
    it.setdefault("prices", {})
    it.setdefault("last_price", None)
    it.setdefault("last_date", None)
    done = {p["report_id"] for p in it["periods"]}
    have = {p["period"] for p in it["periods"] if p.get("status") == "ok"}   # период уже есть (в т.ч. с сайта эмитента) — не платим за повтор
    new, drop = [], set()
    for r in sorted(gir_reports(org["id"]), key=lambda r: (r["year"], r["months"])):
        if not has_key or (r["report_id"] in done and not force) or (not force and (report_key_of(r) in have or recently_failed(it, r["report_id"]))):
            continue
        if time.time() - started > BUDGET_S:
            print(f"{it['ticker']}: бюджет времени исчерпан, отчёт {report_key_of(r)} — в следующий раз")
            continue
        key = report_key_of(r)
        pdf = gir_pdf(inn, r, tmp)
        if pdf is None:
            print(f"{it['ticker']} {key}: в ГИР БО нет PDF")
            mark_failed(it, r["report_id"])
            continue
        x, how = extract(pdf)
        pdf.unlink(missing_ok=True)
        if not x:
            print(f"{it['ticker']} {key}: модель не вернула данные (страницы: {how})")
            mark_failed(it, r["report_id"])
            continue
        (it.get("failed") or {}).pop(str(r["report_id"]), None)
        ps = report_periods(x, key, r["report_id"])
        if force:
            drop.add(r["report_id"])
        new += ps
        print(f"{it['ticker']} {key}: " + ", ".join(f"{p['period']} {p['status']}" for p in ps) + f" (страницы: {how})"
              + "".join(f"\n    {i}" for p in ps for i in p["issues"]))
    it["periods"] = merge_periods([p for p in it["periods"] if p.get("report_id") not in drop], new)
    if it["periods"]:
        issuers[inn] = it


if __name__ == "__main__":
    sys.exit(main())
