"""
Сборщик данных для статического сайта.

Раз в день (GitHub Actions / Yandex Cloud Function / cron) забирает ряды, которые
браузер пользователя не может получить сам (у cbr.ru нет CORS), и сохраняет их
в public/data/*.json. Сайт читает эти файлы как обычные статические ресурсы.

    python -m scripts.collect_data            # все источники
    python -m scripts.collect_data --only cbr_gold ruonia

Формат каждого файла:
    {"id": ..., "title": ..., "unit": ..., "source": ..., "updated": ISO-время,
     "first": "YYYY-MM-DD", "last": "YYYY-MM-DD", "data": [["YYYY-MM-DD", value], ...]}

Источник risk_free (ISS, собирается вместе с рядами ЦБ) — безрисковая ставка платформы
(core/data/risk_free.py), unit "доля годовых": доходность к погашению индекса коротких ОФЗ RUGBITR1Y
(поле YIELD), до его первой даты — RGBEY (эффективная доходность рынка ОФЗ, engine state) без поправки
на спред. Дополнительные поля: "splice_date" (первая дата RUGBITR1Y) и
"sources": [{"id": "RGBEY", …, "from", "till"}, {"id": "RUGBITR1Y", …, "from"}].

Источники T-Invest API (kind = "tinvest") требуют токена в переменной окружения
TINVEST_TOKEN (только чтение). Их файлы — {"updated", "source": "T-Invest API", "data": ...}:
    tinvest_shares.json  — акции TQBR: тикер, ISIN, сектор, лот, uid, asset_uid, флаги, logo / logo_color
                           (brand.logo_name / logo_base_color, если есть; то же в tinvest_etfs.json);
    tinvest_etfs.json    — фонды TQBR/TQTF: тип активов, fixed_commission (% год.), …;
    dividends.json       — {"TICKER": [выплаты по возрастанию record_date]}, 2008-01-01 … сегодня+365 дн.;
    fundamentals.json    — {"TICKER": {pe, pb, …}} (соответствие полям proto — FUNDAMENTAL_FIELDS).
Без токена эти источники получают статус {"ok": false, "skipped": true} и сбоем не считаются.

Источник RusETFs (kind = "rusetfs", токен не нужен) — JSON-API скринера rusetfs.com:
    rusetfs_funds.json   — {"updated", "source": "RusETFs (rusetfs.com)", "source_url",
                            "data": [записи core.data.rusetfs.normalize: ticker, УК, комиссия
                            commission_pct (% год.), СЧА aum_rub (руб.), класс активов, …]}.
Источник symbol_stats (kind = "iss", default = False — только явно: --only symbol_stats) — ночной
расчёт рейтингов по месячным свечам ISS (core/analytics/ranking.py):
    symbol_stats.json    — {"updated", "source": "ISS MOEX (расчёт FinServ)", "rf", "window",
                            "classes": {"share": {"n"}, "fund": {"n"}}, "items": {"SBER": {"class", "name" (SHORTNAME ISS), "ret_6m" (period_returns
                            "6M" на конец прошлого месяца: у акций — с дивидендами, у фондов — по цене),
                            sharpe, sortino, omega, calmar, martin, cagr, volatility, max_drawdown, months,
                            "rank": {…}, "score"}}}; котировки в файл не пишутся.
Источник portfolios (kind = "portfolios", default = False — только явно: --only portfolios) — портфели
каталога core/analytics/portfolios.py по индексам полной доходности ISS и рядам ЦБ (без демо-данных):
    portfolios.json      — {"updated", "source", "initial": 100000, "groups", "items": {slug: {"row": строка
                            portfolios_table, "report": portfolio_report, "stale"?, "stale_date"?}},
                            "series": {slug: [[дата, стоимость], ...] месячные}, "series_benchmark": {slug:
                            бенчмарк на тех же датах}, "risk_return": {"1Y"|"5Y"|"10Y": [{id, name, group, ret,
                            volatility, from, to}]}, "skipped": {slug: причина}, "stale": {slug: {stale_date,
                            reason}}, "last"}; доли — в долях.
Источник screener_bonds (kind = "bonds", default = False — только явно: --only screener_bonds) — витрины ISS
TQOB и TQCB для скринера облигаций:
    screener_bonds.json  — {"updated", "source": "ISS MOEX", "boards", "data": [{secid, name, board, yield,
                            duration_days, coupon_pct, coupon_freq, maturity_date, offer_date, listing_level,
                            volume_rub, price_pct, nkd, face_currency}]}; yield и coupon_pct — доли, price_pct — % номинала.
Источник macro (kind = "macro", default = True) — бегущая строка главной:
    macro.json           — {"updated", "source", "items": [{id, label, value, unit, prev, change, change_kind
                            "pp"|"pct", as_of, source}]}; id: key_rate, ruonia, usd, eur, cny, imoex, gold,
                            inflation (см. web/CONTRACT.md). Читает key_rate/ruonia_rate/cbr_gold.json этого прогона.
Источник deposits (kind = "deposits", default = False — только явно: --only deposits) — витрина вкладов
агрегаторов Сравни, Банки.ру, Финуслуги (core/data/deposits_sources.py, core/analytics/deposits.py):
    deposits.json        — компактный формат (pack_deposits): {"format": 2, "updated", "region", "sources",
                            "banks", "strings", "fields", "rows"}; разворачивается unpack_deposits / loadDeposits
                            в строки {id, bank, name, term_days, rate (номинальная, доля), …} (web/CONTRACT.md,
                            «Вклады»); упавший агрегатор — записи из прошлого файла. Логотипы банков —
                            web/img/banks/ (core/data/bank_logos.py), справочник загрузок — bank_logos.json.
Порядок сбора: ряды ЦБ -> RusETFs -> T-Invest -> ISS (рейтинги) -> портфели -> облигации.
    python -m scripts.collect_data --skip symbol_stats   # исключить источник

Если источник не ответил, прежний файл остаётся нетронутым, а в status.json
записывается ошибка — сайт продолжает работать на последних успешных данных.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Callable

import pandas as pd
import requests

from core.config import ROOT, RUSETFS_URL
from core.data import cbr, risk_free, rusetfs, tinvest

OUT = ROOT / "public" / "data"
START = "2008-01-01"


def _rows(s: pd.Series, digits: int) -> list:
    s = s.dropna().sort_index()
    return [[d.strftime("%Y-%m-%d"), round(float(v), digits)] for d, v in s.items()]


SOURCES: dict[str, dict] = {
    "cbr_gold": {
        "title": "Золото, учётная цена Банка России",
        "unit": "руб./г",
        "source": "https://www.cbr.ru/scripts/xml_metall.asp",
        "load": lambda: cbr.gold_price(START),
        "digits": 2,
        "min_rows": 3000,
    },
    "ruonia_rate": {
        "title": "Ставка RUONIA",
        "unit": "% годовых",
        "source": "https://www.cbr.ru/DailyInfoWebServ/DailyInfo.asmx (RuoniaXML)",
        "load": lambda: cbr.ruonia_rates(START),
        "digits": 4,
        "min_rows": 3000,
    },
    "ruonia_index": {
        "title": "Индекс денежного рынка (накопленная RUONIA, база 100)",
        "unit": "пункты",
        "source": "расчёт по RUONIA: I_t = I_{t-1} × (1 + r_{t-1} × дней / 365)",
        "load": lambda: cbr.ruonia_index(START),
        "digits": 5,
        "min_rows": 3000,
    },
    "key_rate": {
        "title": "Ключевая ставка Банка России",
        "unit": "доля годовых",
        "source": "https://www.cbr.ru/DailyInfoWebServ/DailyInfo.asmx (KeyRateXML)",
        "load": lambda: cbr.key_rate("2013-09-13"),
        "digits": 4,
        "min_rows": 2000,
    },
    "deposit_rate": {
        "title": "Средняя ставка банков по рублёвым вкладам населения от 181 дня до 1 года",
        "unit": "доля годовых",
        "source": "https://www.cbr.ru/statistics/bank_sector/int_rat/ (JSON cbr.ru/dataservice)",
        "load": lambda: cbr.deposit_rate(),
        "digits": 4,
        "min_rows": 140,
    },
    # безрисковая ставка платформы (core/data/risk_free.py): YIELD RUGBITR1Y, до 11.01.2011 — RGBEY;
    # данные ISS, а не ЦБ, но формат и порядок сбора — как у рядов ЦБ (файл нужен шагу «Рейтинги»)
    "risk_free": {
        "title": risk_free.TITLE,
        "unit": risk_free.UNIT,
        "source": risk_free.SOURCE,
        "load": lambda: risk_free.build(),
        "meta": risk_free.file_meta,      # splice_date, sources
        "digits": 4,
        "min_rows": 5000,
    },
}


# ------------------------------------------------------------------ T-Invest API
TINVEST_SOURCE = "T-Invest API"
MAX_FAIL_SHARE = 0.20          # доля сбоев по тикерам / пачкам, после которой источник = сбой

# короткое имя в fundamentals.json -> поле GetAssetFundamentalsResponse.StatisticResponse
# (instruments.proto). Значения как есть (0 -> null по документации API), без пересчёта.
FUNDAMENTAL_FIELDS = {
    "pe": "pe_ratio_ttm", "ps": "price_to_sales_ttm", "pb": "price_to_book_ttm",
    "p_fcf": "price_to_free_cash_flow_ttm", "ev_ebitda": "ev_to_ebitda_mrq", "ev_sales": "ev_to_sales",
    "nd_ebitda": "net_debt_to_ebitda", "debt_equity": "total_debt_to_equity_mrq",
    "roe": "roe", "roa": "roa", "roic": "roic", "net_margin": "net_margin_mrq",
    "market_cap": "market_capitalization", "free_float": "free_float",
    "shares_outstanding": "shares_outstanding", "revenue_ttm": "revenue_ttm",
    "ebitda_ttm": "ebitda_ttm", "net_income_ttm": "net_income_ttm", "eps_ttm": "eps_ttm",
    "fcf_ttm": "free_cash_flow_ttm", "dividend_yield_ttm": "dividend_yield_daily_ttm",
    "dividend_rate_ttm": "dividend_rate_ttm", "payout_ratio": "dividend_payout_ratio_fy",
    "five_years_avg_dividend_yield": "five_years_average_dividend_yield", "beta": "beta",
    "high_52w": "high_price_last_52_weeks", "low_52w": "low_price_last_52_weeks",
    "currency": "currency", "fiscal_period_end": "fiscal_period_end_date",
}


TINVEST_BUDGET_MIN = 12.0      # общий бюджет времени на все источники T-Invest, мин
MAX_CONSECUTIVE_FAILS = 10     # подряд сбоев сервиса (5xx/429/сеть) — источник прерывается
DIVIDEND_RETRIES = 2           # повторов на один GetDividends (вызовов сотни)


class Skipped(Exception):
    """Источник пропущен (нет токена) — не сбой."""


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def _write(name: str, payload: dict, indent: int | None = None) -> None:
    """Атомарная запись: при сбое посреди записи прежний файл не портится, .tmp удаляется."""
    tmp = OUT / f".{name}.json.tmp"
    text = (json.dumps(payload, ensure_ascii=False, indent=indent) if indent is not None
            else json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    try:
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(OUT / f"{name}.json")
    except BaseException:
        tmp.unlink(missing_ok=True)      # не оставлять мусор: workflow делает git add public/data
        raise


def _previous(name: str) -> dict:
    """Прежний файл источника (или {}), для сравнения data и подстановки пропусков."""
    try:
        prev = json.loads((OUT / f"{name}.json").read_text(encoding="utf-8"))
        return prev if isinstance(prev, dict) else {}
    except (OSError, ValueError):
        return {}


def _client(ctx: dict) -> "tinvest.TInvestClient":
    if "client" not in ctx:
        if not os.environ.get("TINVEST_TOKEN", "").strip():
            raise Skipped("нет токена")
        c = tinvest.TInvestClient()
        # бюджет времени — по часам клиента (в тестах они виртуальные)
        c.deadline = c._clock() + ctx.get("budget_min", TINVEST_BUDGET_MIN) * 60
        ctx["client"] = c
    return ctx["client"]


def _shares(ctx: dict) -> list[dict]:
    """Акции TQBR: из текущего прогона (источник tinvest_shares) или свежим запросом.
    Если Shares упал или список не прошёл проверку здравости, зависимые источники
    (dividends, fundamentals) тоже получают сбой без повторного запроса Shares;
    их прежние файлы остаются."""
    if "shares_error" in ctx:
        raise RuntimeError(f"список акций не прошёл проверку ({ctx['shares_error']})")
    if "shares" not in ctx:
        client = _client(ctx)
        try:
            rows = tinvest.shares(client)
        except Exception as e:  # noqa: BLE001
            ctx["shares_error"] = f"{type(e).__name__}: {str(e)[:200]}"
            raise
        need = SOURCES.get("tinvest_shares", {}).get("min_rows", 150)
        if len(rows) < need:
            ctx["shares_error"] = f"акций {len(rows)} < {need}"
            raise ValueError(f"слишком мало акций: {len(rows)} < {need} — ответ похож на ошибку")
        ctx["shares"] = rows
    return ctx["shares"]


def _check(what: str, n: int, need: int) -> None:
    if n < need:
        raise ValueError(f"слишком мало {what}: {n} < {need} — ответ похож на ошибку")


def _tolerant(items: list, fn: Callable, label: Callable, what: str) -> tuple[list, list]:
    """fn(item) по каждому элементу; ошибка элемента — лог и пропуск. Источник — сбой, если:
    доля сбоев > MAX_FAIL_SHARE; MAX_CONSECUTIVE_FAILS сбоев сервиса подряд (5xx/429/сеть —
    TInvestError.transient; 4xx по конкретной бумаге в серию не входят); исчерпан бюджет времени.
    Возвращает ([(item, результат)], [item со сбоем])."""
    res, failed, streak = [], [], 0
    for it in items:
        try:
            res.append((it, fn(it)))
            streak = 0
        except Exception as e:  # noqa: BLE001
            if getattr(e, "budget", False):
                raise RuntimeError(f"исчерпан бюджет времени T-Invest ({what}: обработано "
                                   f"{len(res) + len(failed)} из {len(items)})") from None
            failed.append(it)
            streak = streak + 1 if getattr(e, "transient", True) else 0
            if len(failed) <= 20:        # не засоряем лог Actions при массовом сбое
                print(f"  пропуск {what} {label(it)}: {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
            if streak >= MAX_CONSECUTIVE_FAILS:
                raise RuntimeError(f"{streak} сбоев сервиса подряд ({what}) — источник прерван; "
                                   f"последний: {type(e).__name__}: {str(e)[:200]}") from None
    if len(failed) > 20:
        print(f"  … всего пропусков {what}: {len(failed)}", file=sys.stderr)
    if items and len(failed) / len(items) > MAX_FAIL_SHARE:
        raise RuntimeError(f"сбоев {len(failed)} из {len(items)} ({what}) — больше {MAX_FAIL_SHARE:.0%}")
    return res, failed


def tinvest_shares(ctx: dict, spec: dict) -> tuple:
    rows = sorted(_shares(ctx), key=lambda r: r["ticker"] or "")
    _check("акций", len(rows), spec["min_rows"])          # порог _shares задан SOURCES
    return rows, len(rows)


def tinvest_etfs(ctx: dict, spec: dict) -> tuple:
    rows = sorted(tinvest.etfs(_client(ctx)), key=lambda r: r["ticker"] or "")
    _check("фондов", len(rows), spec["min_rows"])
    return rows, len(rows)


def tinvest_bonds(ctx: dict, spec: dict) -> tuple:
    """Облигации с логотипом эмитента (T-Invest Bonds) для значков в скринере и поиске."""
    rows = sorted(tinvest.bonds(_client(ctx)), key=lambda r: r["ticker"] or "")
    _check("облигаций с логотипом", len(rows), spec["min_rows"])
    return rows, len(rows)


# поля выплаты, которые не сохраняем: close_price — котировка Мосбиржи (в git их не храним)
DIVIDEND_DROP = ("close_price",)


def tinvest_dividends(ctx: dict, spec: dict) -> tuple:
    """Выплаты по всем акциям из tinvest_shares и фондам из tinvest_etfs.json (собран раньше в этом прогоне). Для тикеров со сбоем запроса подставляются
    записи из прежнего dividends.json; в статус — число и список (до 20) таких тикеров."""
    client = _client(ctx)
    till = (dt.date.today() + dt.timedelta(days=365)).isoformat()
    funds = _previous("tinvest_etfs").get("data") or []
    items = [r for r in [*_shares(ctx), *funds] if r.get("uid") and r.get("ticker")]
    got, failed = _tolerant(
        items, lambda r: tinvest.dividends(client, r["uid"], START, till, retries=DIVIDEND_RETRIES),
        lambda r: r["ticker"], "дивидендов")
    data: dict[str, list] = {}
    for share, rows in got:
        if rows:
            data.setdefault(share["ticker"], []).extend(
                {k: v for k, v in r.items() if k not in DIVIDEND_DROP} for r in rows)
    prev = _previous("dividends").get("data")
    prev = prev if isinstance(prev, dict) else {}
    missing = sorted({r["ticker"] for r in failed})
    reused = 0
    for t in missing:
        if isinstance(prev.get(t), list) and prev[t] and t not in data:
            data[t] = [{k: v for k, v in r.items() if k not in DIVIDEND_DROP}
                       for r in prev[t] if isinstance(r, dict)]
            reused += 1
    data = {t: tinvest.fix_dividends(t, tinvest.dedup_dividends(rows)) for t, rows in sorted(data.items())}
    _check("тикеров с дивидендами", len(data), spec["min_rows"])
    extra = {"missing": len(missing), "missing_tickers": missing[:20], "reused_previous": reused} \
        if missing else {}
    return data, len(data), extra


def tinvest_fundamentals(ctx: dict, spec: dict) -> tuple:
    client = _client(ctx)
    by_asset: dict[str, list[str]] = {}
    for r in _shares(ctx):
        if r.get("asset_uid") and r.get("ticker"):
            by_asset.setdefault(r["asset_uid"], []).append(r["ticker"])
    uids = list(by_asset)
    n = tinvest.FUNDAMENTALS_BATCH
    batches = [uids[i:i + n] for i in range(0, len(uids), n)]
    got, _ = _tolerant(batches, lambda b: tinvest.fundamentals(client, b),
                       lambda b: f"пачка из {len(b)}", "фундаментальных показателей")
    data: dict[str, dict] = {}
    for _, recs in got:
        for uid, rec in recs.items():
            short = {k: rec.get(src) for k, src in FUNDAMENTAL_FIELDS.items()}
            if not any(v is not None for k, v in short.items() if k != "currency"):
                continue                     # пустая запись — данных по активу нет
            for ticker in by_asset.get(uid, []):
                data[ticker] = short
    _check("фундаментальных записей", len(data), spec["min_rows"])
    return dict(sorted(data.items())), len(data)


def collect_tinvest(name: str, spec: dict, ctx: dict) -> dict:
    left = ctx["client"]._left() if "client" in ctx else None
    if left is not None and left <= 0:
        raise RuntimeError("исчерпан бюджет времени T-Invest — источник не запускался")
    data, n, *extra = spec["collect"](ctx, spec)
    prev = _previous(name)
    # updated меняется только при изменении данных: не перекоммичивать большие файлы ежедневно
    updated = prev.get("updated") if prev.get("data") == data and prev.get("updated") else _now()
    _write(name, {"updated": updated, "source": TINVEST_SOURCE, "data": data})
    return {"ok": True, "rows": n, "last": dt.date.today().isoformat(), **(extra[0] if extra else {})}


# порядок важен: акции -> фонды -> дивиденды -> фундаментальные показатели
# (RusETFs добавляется в SOURCES ниже, но main() всё равно собирает его до T-Invest)
SOURCES.update({
    "tinvest_shares": {"kind": "tinvest", "title": "Акции TQBR (справочник T-Invest)",
                       "collect": tinvest_shares, "min_rows": 150},
    "tinvest_etfs": {"kind": "tinvest", "title": "Фонды TQBR/TQTF (справочник T-Invest)",
                     "collect": tinvest_etfs, "min_rows": 50},
    # default=False — только явно (--only tinvest_bonds), отдельным шагом workflow
    "tinvest_bonds": {"kind": "tinvest", "default": False, "title": "Облигации с логотипом (справочник T-Invest)",
                      "collect": tinvest_bonds, "min_rows": 100},
    "dividends": {"kind": "tinvest", "title": "Дивиденды (T-Invest GetDividends)",
                  "collect": tinvest_dividends, "min_rows": 50},
    "fundamentals": {"kind": "tinvest", "title": "Фундаментальные показатели (T-Invest)",
                     "collect": tinvest_fundamentals, "min_rows": 100},
})


# ------------------------------------------------------------------ RusETFs
RUSETFS_SOURCE = "RusETFs (rusetfs.com)"
RUSETFS_MIN_COMMISSION_SHARE = 0.80   # доля фондов с комиссией, ниже — ответ похож на ошибку


def _rusetfs_session():
    """Сессия HTTP для RusETFs (в тестах подменяется фейковой)."""
    return requests.Session()


def rusetfs_funds(spec: dict) -> tuple:
    """Справочник фондов RusETFs; проверка здравости: ≥ min_rows фондов и ≥ 80 % с комиссией > 0."""
    rows = rusetfs.normalize(rusetfs.fetch_screener(session=_rusetfs_session()))
    _check("фондов RusETFs", len(rows), spec["min_rows"])
    # нулевая комиссия в санити не засчитывается: в живых данных минимум ~0,2 %, массовые нули — сбой
    with_fee = sum((r["commission_pct"] or 0) > 0 for r in rows)
    if with_fee < RUSETFS_MIN_COMMISSION_SHARE * len(rows):
        raise ValueError(f"комиссия > 0 есть у {with_fee} из {len(rows)} фондов — меньше "
                         f"{RUSETFS_MIN_COMMISSION_SHARE:.0%}, ответ похож на ошибку")
    return rows, len(rows), {"with_commission": with_fee}


def collect_rusetfs(name: str, spec: dict) -> dict:
    """Как collect_tinvest: атомарная запись, updated меняется только при изменении data;
    при сбое (исключение до _write) прежний файл не трогается."""
    data, n, extra = spec["collect"](spec)
    prev = _previous(name)
    updated = prev.get("updated") if prev.get("data") == data and prev.get("updated") else _now()
    _write(name, {"updated": updated, "source": RUSETFS_SOURCE, "source_url": spec["source_url"],
                  "data": data})
    return {"ok": True, "rows": n, "last": dt.date.today().isoformat(), **extra}


SOURCES["rusetfs_funds"] = {"kind": "rusetfs", "title": "Фонды: комиссии, УК, СЧА (RusETFs)",
                            "source_url": RUSETFS_URL, "collect": rusetfs_funds, "min_rows": 150}


# ------------------------------------------------------------------ рейтинги (ISS)
SYMBOL_STATS_SOURCE = "ISS MOEX (расчёт FinServ)"
SYMBOL_STATS_BUDGET_MIN = 10.0     # бюджет времени источника, мин (шаг workflow «Рейтинги» — 15 мин)
SYMBOL_STATS_YEARS = 10            # окно — до 10 лет полных месяцев
SYMBOL_STATS_MIN_MONTHS = 36       # минимум месячных доходностей для попадания в рейтинг
_clock = time.monotonic            # часы бюджета (в тестах подменяются)


# смена тикера при редомициляции: акции торгуются под новым SECID с 08.07.2024 (1:1, цены непрерывны:
# YNDX 06.2024 = 4071, YDEX 07.2024 = 3892), история на ISS — под старым; ISS соответствия не отдаёт,
# поэтому таблица задана здесь. Без склейки у YDEX < 36 мес. и он выпадал из symbol_stats (ret_6m = null)
# источник даты 08.07.2024: проверить (сообщение Мосбиржи / ISS securities YDEX), сети при правке не было
# ponytail: склеиваются только цены; дивиденды старого тикера в dividends.json не переносятся (у YNDX их не было,
# T-Invest отдаёт выплаты под новым тикером) — при редомициляции эмитента с дивидендами добавить склейку
TICKER_PREDECESSORS = {"YDEX": "YNDX"}


class _IssStatsLoader:
    """Доступ к ISS для symbol_stats: только через core/data/iss.py (кэш, ретраи)."""

    def __init__(self):
        self._funds: set[str] = set()

    def securities(self) -> pd.DataFrame:
        """Бумаги режима TQBR с колонками SECID, SECTYPE (акции и паи фондов)."""
        from core.data import iss
        df = iss.shares("TQBR")
        self._funds = set(df.loc[df["SECTYPE"].astype(str).isin(iss.FUND_TYPES), "SECID"])
        return df

    def monthly_closes(self, secid: str, start: str, end: str) -> pd.Series:
        """Месячные цены; свечи ISS уже скорректированы биржей на сплиты. Фонды — склейка TQTF
        (до июня 2026 г.) + TQBR."""
        from core.data import iss
        legacy = ("TQTF",) if secid in self._funds else ()
        s = iss.monthly_closes(secid, start, end, board="TQBR", legacy_boards=legacy)
        old = TICKER_PREDECESSORS.get(secid)
        if old and not s.empty:               # история под прежним тикером — только до первой даты нового
            prev = iss.monthly_closes(old, start, end, board="TQBR")
            prev = prev[prev.index < s.index[0]]
            if not prev.empty:
                s = pd.concat([prev, s]).sort_index()
                s.name = secid
        return s


def _symbol_stats_loader():
    """Загрузчик ISS для symbol_stats (в тестах подменяется фейковым с теми же методами)."""
    return _IssStatsLoader()


def _risk_free_series() -> pd.Series:
    """Безрисковая ставка (доля годовых; доходность коротких ОФЗ RUGBITR1Y, до 11.01.2011 — RGBEY)
    из public/data/risk_free.json, собранного шагом «Сбор». Нет файла или он пуст — ошибка:
    рейтинги без безрисковой ставки не считаем (живой загрузки с ISS здесь нет намеренно)."""
    rows = _previous("risk_free").get("data")
    if not isinstance(rows, list) or not rows:
        raise ValueError("нет public/data/risk_free.json — безрисковая ставка для rf недоступна")
    s = pd.Series({pd.Timestamp(d): float(v) for d, v in rows if d and v is not None}, dtype=float)
    return s[s > 0].sort_index()


def symbol_stats(spec: dict) -> tuple:
    """Коэффициенты и ранги акций (TQBR SECTYPE 1/2/D) и фондов (J/9/A/B) с историей ≥ 36 мес.
    Акции — по полной доходности (total_return_series с дивидендами dividends.json, item "tr": true),
    фонды — по ценам ("tr": false), а с выплатами в dividends.json — тоже по полной доходности; фонд «с выплатой
    дохода» (RusETFs) без сумм выплат в рейтинг не входит. Нет dividends.json — всё по ценам, "total_return": false.
    Сплиты: месячные свечи ISS уже скорректированы биржей задним числом — отдельной корректировки нет,
    "split_adjusted": true по источнику; дивиденды T-Invest — в текущих акциях.
    Месячные цены — свечи ISS interval=31 (один запрос на бумагу), окно — до 10 лет полных месяцев
    (текущий месяц не входит); rf — средняя по времени безрисковая ставка (доходность коротких ОФЗ,
    risk_free.json) за период бумаги (item "rf"),
    верхнее "rf" — за всё окно (справочно).
    Сбои по отдельным бумагам — пропуск; источник — сбой, если сбоев > MAX_FAIL_SHARE,
    MAX_CONSECUTIVE_FAILS подряд, исчерпан бюджет времени или акций в рейтинге < min_rows."""
    from core.analytics import ranking
    from core.data.iss import FUND_TYPES, SHARE_TYPES

    today = dt.date.today()
    till = today.replace(day=1) - dt.timedelta(days=1)                   # конец прошлого месяца
    first = (pd.Timestamp(till) - pd.DateOffset(months=12 * SYMBOL_STATS_YEARS)).to_period("M")
    start = first.to_timestamp().date()                                  # 1-е число месяца базовой цены
    rf_rate = _risk_free_series()
    rf = ranking.mean_rate(rf_rate, first.to_timestamp("M"), till)       # за всё окно (справочно в файле)
    if not math.isfinite(rf):
        raise ValueError("безрисковая ставка за окно не определена")

    # полная доходность акций: дивиденды из dividends.json (T-Invest), собранного шагом «Сбор» или ранее;
    # нет файла — акции по ценам, "total_return": false (сайт покажет пометку)
    from core.analytics.metrics import period_returns, total_return_series
    div_data = _previous("dividends").get("data")
    div_data = div_data if isinstance(div_data, dict) and div_data else None

    payers = {r.get("ticker") for r in _previous("rusetfs_funds").get("data") or []
              if r.get("dividend_policy") == "Выплачивает"}

    loader = _symbol_stats_loader()
    df = loader.securities()
    classes: dict[str, str] = {}
    names: dict[str, str] = {}
    for _, r in df.iterrows():
        sec, st = r.get("SECID"), str(r.get("SECTYPE"))
        if sec and isinstance(r.get("SHORTNAME"), str) and r.get("SHORTNAME"):
            names[sec] = r.get("SHORTNAME")
        if sec and st in SHARE_TYPES:
            classes[sec] = "share"
        elif sec and st in FUND_TYPES:
            classes[sec] = "fund"
    deadline = _clock() + spec.get("budget_min", SYMBOL_STATS_BUDGET_MIN) * 60
    items: dict[str, dict] = {}
    failed: list[str] = []
    short = streak = 0
    secs = sorted(classes)
    for i, sec in enumerate(secs):
        if _clock() > deadline:
            raise RuntimeError(f"исчерпан бюджет времени ({spec.get('budget_min', SYMBOL_STATS_BUDGET_MIN):g} мин): "
                               f"обработано {i} из {len(secs)} бумаг")
        try:
            s = loader.monthly_closes(sec, start.isoformat(), till.isoformat())
            streak = 0
        except Exception as e:  # noqa: BLE001
            failed.append(sec)
            streak += 1
            if len(failed) <= 20:
                print(f"  пропуск свечей {sec}: {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
            if streak >= MAX_CONSECUTIVE_FAILS:
                raise RuntimeError(f"{streak} сбоев ISS подряд — источник прерван; последний: "
                                   f"{type(e).__name__}: {str(e)[:200]}") from None
            continue
        s = s.dropna()
        if s.empty:                          # нет свечей за окно (новая или неторгуемая бумага)
            short += 1
            continue
        s.index = pd.DatetimeIndex(s.index)
        s = s[(s.index >= first.to_timestamp("M")) & (s.index <= pd.Timestamp(till))]
        if len(s) - 1 < SYMBOL_STATS_MIN_MONTHS:
            short += 1
            continue
        divs = ranking.ex_dividends((div_data or {}).get(sec))
        if sec in payers and not divs:   # пай выплачивает доход, а сумм нет: по одной цене показатели неверны
            short += 1
            continue
        tr = div_data is not None and (classes[sec] == "share" or bool(divs))
        if tr:
            s = total_return_series(s, divs)
        # rf — средняя безрисковая ставка за период самой бумаги (а не за всё окно): иначе у бумаг с короткой
        # историей (2022–2026, ставка выше средней за 10 лет) Шарп/Сортино/Омега/Мартин завышены
        rf_sec = ranking.mean_rate(rf_rate, s.index[0], s.index[-1])
        rf_sec = rf_sec if math.isfinite(rf_sec) else rf
        r6 = period_returns(s)["6M"]          # по тому же ряду, что и коэффициенты (у акций — полная доходность)
        items[sec] = {"class": classes[sec], "name": names.get(sec), "tr": tr, "rf": round(rf_sec, 6),
                      "ret_6m": round(r6["ret"], 6) if r6 else None, **ranking.symbol_metrics(s, rf_sec)}
    if len(failed) > 20:
        print(f"  … всего пропусков свечей: {len(failed)}", file=sys.stderr)
    if secs and len(failed) / len(secs) > MAX_FAIL_SHARE:
        raise RuntimeError(f"сбоев {len(failed)} из {len(secs)} бумаг — больше {MAX_FAIL_SHARE:.0%}")
    ranking.rank_items(items)
    n_cls = {c: sum(it["class"] == c for it in items.values()) for c in ("share", "fund")}
    _check("акций с историей ≥ 36 мес.", n_cls["share"], spec["min_rows"])
    body = {
        "total_return": div_data is not None,
        "split_adjusted": True,          # свечи ISS скорректированы на сплиты биржей (проверено 08.10.2026)
        "rf": round(rf, 6),
        "window": {"from": first.to_timestamp("M").date().isoformat(), "till": till.isoformat(),
                   "max_months": 12 * SYMBOL_STATS_YEARS, "min_months": SYMBOL_STATS_MIN_MONTHS},
        "classes": {c: {"n": n} for c, n in n_cls.items()},
        "items": dict(sorted(items.items())),
    }
    extra = {"shares": n_cls["share"], "funds": n_cls["fund"], "short_history": short, "failed": len(failed),
             "total_return": div_data is not None}
    return body, len(items), extra


def collect_symbol_stats(name: str, spec: dict) -> dict:
    """Атомарная запись symbol_stats.json; updated меняется только при изменении rf / window / classes / items;
    при сбое (исключение до _write) прежний файл не трогается. Котировки в файл не пишутся."""
    body, n, extra = spec["collect"](spec)
    prev = _previous(name)
    same = all(prev.get(k) == body[k] for k in body)
    updated = prev.get("updated") if same and prev.get("updated") else _now()
    _write(name, {"updated": updated, "source": SYMBOL_STATS_SOURCE, **body})
    return {"ok": True, "rows": n, "last": body["window"]["till"], **extra}


# kind "iss": собирается после RusETFs и T-Invest; default=False — только явно (--only symbol_stats),
# отдельным шагом workflow «Рейтинги»: полный прогон без аргументов его не запускает
SOURCES["symbol_stats"] = {"kind": "iss", "default": False,
                           "title": "Рейтинги риск/доходность (расчёт по ISS)",
                           "collect": symbol_stats, "min_rows": 100,
                           "budget_min": SYMBOL_STATS_BUDGET_MIN}


# ------------------------------------------------------------------ портфели и стратегии
PORTFOLIOS_SOURCE = "ISS MOEX, Банк России, RusETFs (расчёт FinServ)"


def portfolios(spec: dict) -> tuple:
    """Портфели каталога core/analytics/portfolios.py: стоимость 100 000 ₽ по индексам полной доходности
    (ISS) и рядам ЦБ без подмены демо-данными, коэффициенты со ставкой risk_free.json, комиссии фондов
    из rusetfs_funds.json / tinvest_etfs.json. Портфель без данных — пропуск (skipped в файле); источник —
    сбой, если заново посчитано меньше min_rows портфелей. Пропущенные портфели, которые есть в прежнем
    файле, переносятся оттуда с "stale": true и "stale_date" и перечисляются в "stale" (не в "skipped";
    core.analytics.portfolios.build_file),
    ранг — по полному набору."""
    from core.analytics import portfolios as pf
    body, info = pf.build_file(fallback=False, previous=_previous("portfolios"))
    for pid, why in info["skipped"].items():
        print(f"  пропуск портфеля {pid}: {why[:200]}", file=sys.stderr)
    for pid, st in (body.get("stale") or {}).items():
        print(f"  портфель {pid} перенесён из прежнего файла (на {st['stale_date']}): {st['reason'][:200]}",
              file=sys.stderr)
    _check("портфелей", info["n"], spec["min_rows"])
    stale = info.get("stale", 0)
    return body, info["n"] + stale, {"skipped": len(info["skipped"]), "stale": stale}


def collect_portfolios(name: str, spec: dict) -> dict:
    """Атомарная запись portfolios.json; updated меняется только при изменении содержимого;
    при сбое прежний файл не трогается."""
    body, n, extra = spec["collect"](spec)
    prev = _previous(name)
    same = all(prev.get(k) == body[k] for k in body)
    updated = prev.get("updated") if same and prev.get("updated") else _now()
    _write(name, {"updated": updated, "source": PORTFOLIOS_SOURCE, **body})
    return {"ok": True, "rows": n, "last": body.get("last"), **extra}


# kind "portfolios": после рядов ЦБ / risk_free, RusETFs и рейтингов; default=False — только явно
# (--only portfolios), отдельным шагом workflow «Портфели»: полный прогон без аргументов его не запускает
SOURCES["portfolios"] = {"kind": "portfolios", "default": False,
                         "title": "Портфели и стратегии (расчёт по ISS и ЦБ)",
                         "collect": portfolios, "min_rows": 10}


# ------------------------------------------------------------------ скринер облигаций (ISS)
SCREENER_BONDS_SOURCE = "ISS MOEX"
SCREENER_BONDS_BOARDS = ("TQOB", "TQCB")     # ОФЗ и корпоративные, основной режим


def _num(v, digits: int, scale: float = 1.0, zero_none: bool = False):
    """Число ISS -> округлённый float или None (NaN/пусто; 0 — тоже None, если zero_none)."""
    try:
        f = float(v) * scale
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f) or (zero_none and f == 0):
        return None
    return round(f, digits)


def _iss_date(v):
    """Дата ISS -> 'YYYY-MM-DD' или None ('0000-00-00', пусто, NaT)."""
    try:
        t = pd.Timestamp(v)
    except (TypeError, ValueError):
        return None
    return None if pd.isna(t) else t.date().isoformat()


def write_bond_quotes(data: list, updated: str) -> None:
    """Лёгкий bond_quotes.json для плашек «Популярных»: только ОФЗ (TQOB) с ценой и доходностью;
    {secid: {price_pct, price_rub, facevalue, yield, maturity_date}}. updated — как у screener_bonds.json.
    price_rub — чистая цена в рублях = price_pct × текущий номинал / 100 (копейки); нет номинала — None."""
    def rub(r):
        fv = r.get("facevalue")
        return round(r["price_pct"] * fv / 100 + 1e-9, 2) if fv else None
    items = {r["secid"]: {"price_pct": r["price_pct"], "price_rub": rub(r), "facevalue": r.get("facevalue"),
                          "yield": r["yield"], "maturity_date": r["maturity_date"]}
             for r in data if r.get("board") == "TQOB" and r.get("price_pct") and r.get("yield")}
    _write("bond_quotes", {"updated": updated, "source": SCREENER_BONDS_SOURCE, "items": items})


YIELD_BOUNDS = (-0.10, 1.00)   # доходность вне этих границ — артефакт расчёта по случайной цене, не показываем
MIN_TRADED_FOR_VOLUME_RULE = 1 / 3


def clean_bond_yields(rows: list) -> list:
    """yield = None вне YIELD_BOUNDS и у выпусков без оборота за день. Правило оборота не применяется, пока
    сделки есть меньше чем у трети выпусков: это начало торгового дня, а не неликвидность."""
    by_volume = sum(bool(r["volume_rub"]) for r in rows) >= len(rows) * MIN_TRADED_FOR_VOLUME_RULE
    for r in rows:
        y = r["yield"]
        if y is not None and (not YIELD_BOUNDS[0] <= y <= YIELD_BOUNDS[1] or (by_volume and not r["volume_rub"])):
            r["yield"] = None
    return rows


def screener_bonds(spec: dict) -> tuple:
    """Облигации режимов TQOB и TQCB для скринера (одна витрина ISS на режим через core.data.iss.bonds).
    В файл попадают все непогашенные выпуски с ценой (LAST, иначе PREVPRICE), без отсечения по обороту:
    сбор идёт ночью, и оборот «за сегодня» не годится как критерий состава — фильтрует пользователь.
    Единицы: yield и coupon_pct — доли (ISS отдаёт проценты); price_pct — % от номинала, как в ISS;
    nkd — в валюте расчётов (в TQOB/TQCB — рубли); volume_rub — VALTODAY_RUR на момент сбора;
    facevalue — FACEVALUE ISS (текущий номинал, у амортизируемых/индексируемых ≠ 1000);
    yield — EFFECTIVEYIELD (marketdata_yields), иначе YIELD; к погашению или к оферте, как считает биржа;
    0 у доходности и дюрации — нет данных (null); доходность чистится clean_bond_yields. coupon_freq — round(365 / COUPONPERIOD)."""
    from core.data import iss
    today = dt.date.today().isoformat()
    rows, extra = [], {}
    for board in SCREENER_BONDS_BOARDS:
        df = iss.bonds(board)
        n = 0
        for r in df.to_dict("records"):
            mat = _iss_date(r.get("MATDATE"))
            price = _num(r.get("PRICE"), 4, zero_none=True)
            if not r.get("SECID") or price is None or (mat is not None and mat < today):
                continue
            y = _num(r.get("EFFECTIVEYIELD"), 6, 0.01, zero_none=True)
            dur = _num(r.get("DURATION"), 0, zero_none=True)
            dur = dur if dur is not None else _num(r.get("DURATION_y"), 0, zero_none=True)
            period = _num(r.get("COUPONPERIOD"), 0, zero_none=True)
            vol = _num(r.get("VALTODAY_RUR"), 0)
            rows.append({
                "secid": r["SECID"], "name": next((v for v in (r.get("SHORTNAME"), r.get("SECNAME")) if isinstance(v, str) and v), r["SECID"]),
                "board": board,
                "yield": y if y is not None else _num(r.get("YIELD"), 6, 0.01, zero_none=True),
                "duration_days": int(dur) if dur is not None else None,
                "coupon_pct": _num(r.get("COUPONPERCENT"), 6, 0.01),
                "coupon_freq": round(365 / period) if period else None,
                "maturity_date": mat, "offer_date": _iss_date(r.get("OFFERDATE")),
                "listing_level": int(r["LISTLEVEL"]) if _num(r.get("LISTLEVEL"), 0) is not None else None,
                "volume_rub": int(vol) if vol is not None else None,
                "price_pct": price, "nkd": _num(r.get("ACCRUEDINT"), 2),
                "facevalue": _num(r.get("FACEVALUE"), 2, zero_none=True),   # текущий номинал в валюте номинала
                "face_currency": r.get("FACE_CURRENCY") or "RUB",
            })
            n += 1
        extra[board] = n
        _check(f"облигаций {board}", n, spec["min_rows"][board])
    rows.sort(key=lambda r: (r["board"], r["secid"]))
    return clean_bond_yields(rows), len(rows), extra


def collect_screener_bonds(name: str, spec: dict) -> dict:
    """Как collect_rusetfs: атомарная запись, updated меняется только при изменении data;
    при сбое (исключение до _write) прежний файл не трогается."""
    data, n, extra = spec["collect"](spec)
    prev = _previous(name)
    updated = prev.get("updated") if prev.get("data") == data and prev.get("updated") else _now()
    _write(name, {"updated": updated, "source": SCREENER_BONDS_SOURCE,
                  "boards": list(SCREENER_BONDS_BOARDS), "data": data})
    write_bond_quotes(data, updated)
    return {"ok": True, "rows": n, "last": dt.date.today().isoformat(), **extra}


# kind "bonds": default=False — только явно (--only screener_bonds), отдельным шагом workflow
# «Скринер облигаций»: полный прогон без аргументов его не запускает (и тесты main([]) не уходят в ISS)
SOURCES["screener_bonds"] = {"kind": "bonds", "default": False,
                             "title": "Скринер облигаций TQOB/TQCB (ISS)",
                             "collect": screener_bonds, "min_rows": {"TQOB": 20, "TQCB": 300}}


# ------------------------------------------------------------------ индексы (раздел /indices)
INDICES_SOURCE = "ISS MOEX, Банк России (расчёт FinServ)"


def _etf_names() -> dict[str, str]:
    """Названия БПИФ по тикеру: rusetfs_funds.json, затем tinvest_etfs.json (нет файлов — тикеры без названий)."""
    return {r["ticker"]: r["name"] for f in ("rusetfs_funds", "tinvest_etfs")
            for r in _previous(f).get("data", []) if r.get("ticker") and r.get("name")}


def indices(spec: dict) -> tuple:
    """Карточки индексов каталога (core/analytics/indices.py) по живым рядам ISS / ЦБ без подмены демо-данными.
    Индекс без данных — пропуск; источник — сбой, если собрано меньше min_rows."""
    from core.analytics import indices as ix
    from core.data.universe import load_series
    body, skipped = ix.build(lambda k: load_series(k, START, fallback=False), _etf_names())
    for k, why in skipped.items():
        print(f"  пропуск индекса {k}: {why}", file=sys.stderr)
    _check("индексов", len(body["items"]), spec["min_rows"])
    return body, len(body["items"]), {"skipped": len(skipped), "skipped_keys": skipped}


def collect_indices(name: str, spec: dict) -> dict:
    """Атомарная запись indices.json; updated меняется только при изменении содержимого;
    при сбое прежний файл не трогается."""
    body, n, extra = spec["collect"](spec)
    prev = _previous(name)
    updated = prev.get("updated") if all(prev.get(k) == v for k, v in body.items()) and prev.get("updated") else _now()
    _write(name, {"updated": updated, "source": INDICES_SOURCE, **body})
    return {"ok": True, "rows": n, "last": body["as_of"], **extra}


# default=False — только явно (--only indices), отдельным шагом workflow «Индексы»
SOURCES["indices"] = {"kind": "indices", "default": False, "title": "Индексы (расчёт по ISS и ЦБ)",
                      "collect": indices, "min_rows": 8}


# ------------------------------------------------------------------ логотипы УК и облигаций эмитента
def uk_logos(spec: dict) -> tuple:
    """Логотипы УК и облигаций (core/analytics/uk_logos.py) по уже собранным файлам public/data.
    Нет RusETFs или справочника T-Invest — сбой источника, прежний файл не трогается."""
    from core.analytics import uk_logos as ul
    rows = {f: _previous(f).get("data", []) for f in
            ("rusetfs_funds", "tinvest_etfs", "tinvest_shares", "tinvest_bonds", "screener_bonds")}
    for f in ("rusetfs_funds", "tinvest_etfs", "tinvest_shares"):
        _check(f"строк {f}", len(rows[f]), spec["min_rows"])
    body = ul.build(rows["rusetfs_funds"], rows["tinvest_etfs"], rows["tinvest_shares"],
                    rows["tinvest_bonds"], rows["screener_bonds"], web_dir=ROOT / "web")
    return body, len(body["uk"]), {"with_logo": sum(1 for v in body["uk"].values() if v["logo"]),
                                   "bonds_issuer": len(body["bonds_issuer"])}


def collect_uk_logos(name: str, spec: dict) -> dict:
    """Атомарная запись uk_logos.json; updated меняется только при изменении содержимого."""
    body, n, extra = spec["collect"](spec)
    prev = _previous(name)
    updated = prev.get("updated") if all(prev.get(k) == v for k, v in body.items()) and prev.get("updated") else _now()
    from core.analytics.uk_logos import SOURCE
    _write(name, {"updated": updated, "source": SOURCE, **body})
    return {"ok": True, "rows": n, "last": updated[:10], **extra}


# default=False — только явно (--only uk_logos), после tinvest_bonds
SOURCES["uk_logos"] = {"kind": "uk_logos", "default": False, "title": "Логотипы УК и облигаций",
                       "collect": uk_logos, "min_rows": 20}


# ------------------------------------------------------------------ бегущая строка главной (macro.json)
MACRO_SOURCE = "Банк России, ISS MOEX"
MACRO_STALE_DAYS = {"daily": 5, "inflation": 70}   # порог устаревания as_of, календарных дней
MACRO_WINDOW_DAYS = 14        # окно для «последнее и предыдущее значение» (праздники, выходные)


def _last_two(s: pd.Series) -> tuple:
    s = s.dropna().sort_index()
    if s.empty:
        raise ValueError("пустой ряд")
    d = s.index[-1]
    return d.strftime("%Y-%m-%d"), float(s.iloc[-1]), (float(s.iloc[-2]) if len(s) > 1 else None)


def _file_series(name: str, scale: float = 1.0, distinct: bool = False) -> pd.Series:
    """Ряд из public/data/<name>.json; distinct — только точки смены значения (ключевая ставка пишется ежедневно)."""
    rows = _previous(name).get("data")
    if not isinstance(rows, list) or not rows:
        raise ValueError(f"нет public/data/{name}.json")
    s = pd.Series({pd.Timestamp(d): float(v) * scale for d, v in rows if v is not None}, dtype=float).sort_index()
    return s[s.diff().ne(0)] if distinct else s


def _macro_item(id_: str, label: str, unit: str, kind: str, source: str, as_of: str, v: float, prev, digits: int = 2):
    ch = None
    if prev is not None and (kind == "pp" or prev != 0):     # для pct ноль в знаменателе недопустим, для pp ноль — норма
        ch = round(v - prev, 2) if kind == "pp" else round((v / prev - 1) * 100, 2)
    return {"id": id_, "label": label, "value": round(v, digits), "unit": unit,
            "prev": round(prev, digits) if prev is not None else None, "change": ch,
            "change_kind": kind, "as_of": as_of, "source": source}


def macro(spec: dict) -> tuple:
    """Показатели бегущей строки главной. Каждый — из официального источника; сбой одного показателя не валит
    источник: берётся запись из прежнего macro.json (as_of старый), нет прежней — показатель пропускается.
    Источник — сбой, если свежих показателей меньше min_rows (файл не трогается).
    key_rate: п.п. к предыдущему значению ставки; ruonia: п.п. к предыдущему дню; usd/eur/cny: курс ЦБ за 1 единицу
    (юань — за 1, номинал 10 учтён в core.data.cbr.currency_rate), % к предыдущему рабочему дню; imoex: закрытие
    ISS, % к предыдущему; gold: учётная цена ЦБ, % к предыдущему; inflation: годовая, MainInfoXML, п.п. к значению
    прежнего файла (метод отдаёт только последнее)."""
    from core.data import iss
    today = dt.date.today()
    start = (today - dt.timedelta(days=MACRO_WINDOW_DAYS)).isoformat()
    prev_items = {i["id"]: i for i in _previous("macro").get("items", []) if isinstance(i, dict) and i.get("id")}
    cbr_src = "Банк России"

    def key_rate():
        d, v, p = _last_two(_file_series("key_rate", 100, distinct=True))
        return _macro_item("key_rate", "Ключевая ставка", "%", "pp", cbr_src, _file_series("key_rate").index[-1].date().isoformat(), v, p)

    def ruonia():
        d, v, p = _last_two(_file_series("ruonia_rate"))
        return _macro_item("ruonia", "RUONIA", "%", "pp", cbr_src, d, v, p, 2)

    def fx(code, label):
        def f():
            d, v, p = _last_two(cbr.currency_rate(code, start, today.isoformat()))
            return _macro_item(code.lower(), label, "₽", "pct", cbr_src, d, v, p, 4)
        return f

    def imoex():
        d, v, p = _last_two(iss.index_history("IMOEX", start, today.isoformat()))
        return _macro_item("imoex", "Индекс Мосбиржи", "пт", "pct", "ISS MOEX", d, v, p)

    def gold():
        d, v, p = _last_two(_file_series("cbr_gold"))
        return _macro_item("gold", "Золото", "₽/г", "pct", cbr_src, d, v, p)

    def inflation():
        d, v = cbr.main_info()["inflation"]
        old = prev_items.get("inflation") or {}
        if old.get("as_of") and d <= old["as_of"]:      # новой публикации нет: change не пересчитываем
            p = old.get("prev")
        else:
            p = old.get("value")
        return _macro_item("inflation", "Инфляция, г/г", "%", "pp", cbr_src, d, v, p)

    makers = [key_rate, ruonia, fx("USD", "Доллар"), fx("EUR", "Евро"), fx("CNY", "Юань"), imoex, gold, inflation]
    ids = ["key_rate", "ruonia", "usd", "eur", "cny", "imoex", "gold", "inflation"]
    items, fresh, errors = [], 0, {}
    for id_, fn in zip(ids, makers):
        try:
            items.append(fn())
            fresh += 1
        except Exception as e:  # noqa: BLE001
            errors[id_] = f"{type(e).__name__}: {str(e)[:150]}"
            print(f"  пропуск показателя {id_}: {errors[id_]}", file=sys.stderr)
            if id_ in prev_items:
                items.append(prev_items[id_])
    _check("свежих показателей", fresh, spec["min_rows"])
    for i in items:                       # stale — as_of старше порога типа (UI такие позиции скрывает)
        limit = MACRO_STALE_DAYS["inflation"] if i["id"] == "inflation" else MACRO_STALE_DAYS["daily"]
        i["stale"] = (today - dt.date.fromisoformat(i["as_of"])).days > limit
    return items, fresh, {"stale": [i for i in errors if i in prev_items], "errors": errors}


def collect_macro(name: str, spec: dict) -> dict:
    """Атомарная запись macro.json; updated меняется только при изменении items; при сбое файл не трогается."""
    items, n, extra = spec["collect"](spec)
    prev = _previous(name)
    updated = prev.get("updated") if prev.get("items") == items and prev.get("updated") else _now()
    _write(name, {"updated": updated, "source": MACRO_SOURCE, "items": items})
    return {"ok": True, "rows": len(items), "last": max(i["as_of"] for i in items), **extra}


# kind "macro": default=True — в ежедневном сборе; идёт после рядов ЦБ (читает key_rate/ruonia_rate/cbr_gold)
SOURCES["macro"] = {"kind": "macro", "title": "Бегущая строка главной (ЦБ, ISS)", "default": True, "collect": macro, "min_rows": 3}


# ------------------------------------------------------------------ вклады (Сравни, Банки.ру, Финуслуги)
DEPOSITS_REGION = "Москва"
DEPOSITS_STALE_DAYS = 14       # записи упавшего агрегатора из прошлого файла — не старше, дней
DEPOSITS_WEB_DIR = ROOT / "web"  # логотипы банков — web/img/banks/ (core.data.bank_logos)
DEPOSITS_LOGO_BUDGET = 150.0   # бюджет времени на загрузку логотипов за прогон, с (остальное — завтра)


def _deposits_session():
    """Сессия HTTP для агрегаторов вкладов (в тестах подменяется фейковой)."""
    return requests.Session()


def _deposits_fetch(source: str, session) -> list[dict]:
    """Записи источника вкладов (core.analytics.deposits.normalize_*) — сеть через core.data.deposits_sources."""
    from core.analytics import deposits as dep
    from core.data import deposits_sources as ds
    if source == "sravni":
        return dep.normalize_sravni(ds.fetch_sravni(session))
    if source == "banki":
        return dep.normalize_banki(ds.fetch_banki(session))
    if source == "finuslugi":
        products, banks = ds.fetch_finuslugi(session)
        return dep.normalize_finuslugi(products, banks)
    raise ValueError(f"неизвестный источник вкладов: {source}")


def _deposits_from_previous(source: str, prev: dict) -> list[dict]:
    """Записи источника из прошлого deposits.json (источник упал): строки, где он есть в sources[],
    с его ссылкой и ставкой. В rate идёт только номинальная ставка источника: элемент sources[] с
    rate_kind == "effective" (Сравни у вкладов с капитализацией) восстанавливается с rate=None,
    как в normalize_sravni; капитализация — из sources[].capitalization, если источник считал её иначе,
    чем объединённая строка, иначе — строки."""
    out = []
    for row in prev.get("data") or []:
        if not isinstance(row, dict):
            continue
        entry = next((s for s in row.get("sources") or [] if isinstance(s, dict) and s.get("id") == source), None)
        if entry is None or not row.get("bank") or not row.get("term_days"):
            continue
        nominal = entry.get("rate_kind", "nominal") != "effective"
        rec = {k: row.get(k) for k in ("bank", "name", "term_days", "rate_min", "amount_min", "amount_max",
                                        "capitalization", "payout", "replenish", "withdraw", "early_close",
                                        "online", "new_clients_only")}
        if nominal and entry.get("capitalization") in ("none", "daily", "monthly", "quarterly", "semiannual", "annual"):
            rec["capitalization"] = entry["capitalization"]   # своя капитализация источника, не строки
        entry = {k: v for k, v in entry.items() if k != "capitalization"}
        rec.update({"rate": entry.get("rate") if nominal else None, "conditions": list(row.get("conditions") or []),
                    "sources": [dict(entry)], "_source": source, "_bank_names": [row["bank"]],
                    "_license": None, "_inn": row.get("bank_inn"), "_logo": row.get("bank_logo")})
        out.append(rec)
    return out


def _deposits_fresh(updated, now: dt.datetime | None = None) -> bool:
    """updated источника (ISO) не старше DEPOSITS_STALE_DAYS дней; нет / не разбирается — False."""
    try:
        t = dt.datetime.fromisoformat(str(updated).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return False
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    now = now or dt.datetime.now(dt.timezone.utc)
    return now - t <= dt.timedelta(days=DEPOSITS_STALE_DAYS)


def _deposits_previous() -> dict:
    """Прошлый deposits.json в развёрнутом виде; повреждённый компактный файл — как будто прошлого файла нет."""
    from core.analytics import deposits as dep
    try:
        return dep.unpack_deposits(_previous("deposits"))
    except (ValueError, TypeError, AttributeError, KeyError) as e:
        print(f"  вклады: прошлый deposits.json не читается ({_short(str(e))}) — считаем, что его нет", file=sys.stderr)
        return {}


def _deposits_logos(data: list[dict], session) -> dict:
    """bank_logo строк: URL CDN агрегатора -> локальный файл web/img/banks/… (core.data.bank_logos), путь
    относительно web/; нет файла -> None. Сбой загрузки не ломает шаг: у банка остаётся прежний файл или null."""
    from core.analytics import deposits as dep
    from core.data import bank_logos
    wanted: dict = {}
    for r in data:
        k = dep.slug(r["bank"])
        if not wanted.get(k):
            wanted[k] = r.get("bank_logo")
    try:
        local, stats = bank_logos.update_logos(wanted, DEPOSITS_WEB_DIR, OUT / "bank_logos.json", session=session,
                                               budget_s=DEPOSITS_LOGO_BUDGET)
    except Exception as e:  # noqa: BLE001
        print(f"  логотипы банков: сбой {type(e).__name__}: {str(e)[:200]}", file=sys.stderr)
        local, stats = {}, {"error": _short(f"{type(e).__name__}: {e}")}
    for r in data:
        r["bank_logo"] = local.get(dep.slug(r["bank"]))
    stats["with_logo"] = len({r["bank"] for r in data if r["bank_logo"]})
    return stats


def deposits(spec: dict) -> tuple:
    """Вклады трёх агрегаторов -> (payload deposits.json без updated, число строк, extra для status.json).

    Каждый источник — отдельно: сбой сети/разбора или меньше min_rows записей — источник получает
    ok:false (error — кратко), его записи берутся из прошлого deposits.json (если они не старше
    DEPOSITS_STALE_DAYS дней, иначе источник выпадает), updated — прежний.
    Ни одного обновившегося источника — исключение: прежний файл не трогается."""
    from core.analytics import deposits as dep
    prev = _deposits_previous()      # компактный формат или старый (переходный); повреждённый — {}
    prev_src = {s.get("id"): s for s in prev.get("sources") or [] if isinstance(s, dict)}
    session = _deposits_session()
    records, statuses, extra = [], {}, {}
    now = _now()
    for src in dep.SOURCE_ORDER:
        meta = dep.SOURCE_META[src]
        try:
            recs = _deposits_fetch(src, session)
            nominal = sum(r.get("rate") is not None for r in recs)
            _check(f"вкладов ({meta['name']})", nominal, spec["min_rows"][src])
            statuses[src] = {"ok": True, "updated": now, "error": None}
            extra[src] = nominal
        except Exception as e:  # noqa: BLE001
            err = _short(f"{type(e).__name__}: {e}")
            prev_updated = (prev_src.get(src) or {}).get("updated")
            if _deposits_fresh(prev_updated):
                recs = _deposits_from_previous(src, prev)
                print(f"  вклады: {meta['name']} — сбой, берём прошлые данные: {err}", file=sys.stderr)
                extra[src] = f"сбой ({len(recs)} из прошлого файла)"
            else:   # прошлые данные старше DEPOSITS_STALE_DAYS (или их нет) — источник выпадает из витрины
                recs = []
                print(f"  вклады: {meta['name']} — сбой, прошлых данных моложе {DEPOSITS_STALE_DAYS} дн. нет: {err}",
                      file=sys.stderr)
                extra[src] = "сбой (прошлые данные устарели)"
            statuses[src] = {"ok": False, "updated": prev_updated, "error": err}
        records.extend(recs)
    if not any(s["ok"] for s in statuses.values()):
        raise RuntimeError("ни один агрегатор вкладов не ответил: " +
                           "; ".join(f"{k}: {v['error']}" for k, v in statuses.items()))
    data = dep.merge_deposits(records)
    _check("вкладов после объединения", len(data), spec["min_rows"]["total"])
    extra["logos"] = _deposits_logos(data, session)
    sources = []
    for src in dep.SOURCE_ORDER:
        meta = dep.SOURCE_META[src]
        count = sum(any(s["id"] == src for s in r["sources"]) for r in data)
        sources.append({"id": src, "name": meta["name"], "url": meta["url"], "count": count, **statuses[src]})
    extra["failed"] = [k for k, v in statuses.items() if not v["ok"]]
    return {"region": DEPOSITS_REGION, "sources": sources, "data": data}, len(data), extra


def collect_deposits(name: str, spec: dict) -> dict:
    """Атомарная запись deposits.json в компактном формате (core.analytics.deposits.pack_deposits, без отступов);
    updated меняется только при изменении data; при исключении до _write прежний файл не трогается."""
    from core.analytics import deposits as dep
    payload, n, extra = spec["collect"](spec)
    prev = _deposits_previous()
    updated = prev.get("updated") if prev.get("data") == payload["data"] and prev.get("updated") else _now()
    _write(name, dep.pack_deposits({"updated": updated, **payload}))
    return {"ok": True, "rows": n, "last": dt.date.today().isoformat(), **extra}


# kind "deposits": default=False — только явно (--only deposits), отдельным шагом workflow «Вклады»
SOURCES["deposits"] = {"kind": "deposits", "default": False,
                       "title": "Вклады (Сравни, Банки.ру, Финуслуги)", "collect": deposits,
                       "min_rows": {"sravni": 50, "banki": 200, "finuslugi": 10, "total": 300}}


# ------------------------------------------------------------------ ряды ЦБ
def collect(name: str, spec: dict) -> dict:
    s: pd.Series = spec["load"]()
    if len(s) < spec["min_rows"]:
        raise ValueError(f"слишком мало строк: {len(s)} < {spec['min_rows']} — ответ похож на ошибку")
    payload = {
        "id": name, "title": spec["title"], "unit": spec["unit"], "source": spec["source"],
        "updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "first": s.index.min().strftime("%Y-%m-%d"), "last": s.index.max().strftime("%Y-%m-%d"),
        **(spec["meta"](s) if spec.get("meta") else {}),
        "data": _rows(s, spec["digits"]),
    }
    _write(name, payload)
    return {"ok": True, "rows": len(s), "last": payload["last"]}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*", help="собрать только указанные источники")
    ap.add_argument("--skip", nargs="*", default=[], metavar="ИСТОЧНИК",
                    help="не собирать указанные источники (применяется после --only)")
    ap.add_argument("--tinvest-budget", type=float, default=TINVEST_BUDGET_MIN, metavar="МИН",
                    help=f"бюджет времени на все источники T-Invest, мин (по умолчанию {TINVEST_BUDGET_MIN:g})")
    args = ap.parse_args(argv)
    if not args.tinvest_budget > 0:
        ap.error("--tinvest-budget должен быть положительным числом минут")
    OUT.mkdir(parents=True, exist_ok=True)

    status_path = OUT / "status.json"
    try:
        status = json.loads(status_path.read_text(encoding="utf-8")) if status_path.exists() else {}
    except ValueError:
        status = {}
    # без --only — все источники, кроме default=False (symbol_stats: отдельный шаг workflow «Рейтинги»)
    names = args.only or [n for n, s in SOURCES.items() if s.get("default", True)]
    unknown = [n for n in [*names, *args.skip] if n not in SOURCES]
    if unknown:
        ap.error(f"неизвестные источники: {', '.join(unknown)}; есть: {', '.join(SOURCES)}")
    names = [n for n in names if n not in set(args.skip)]
    # ЦБ — первым, затем RusETFs, T-Invest — последним: долгий или упавший T-Invest
    # не должен помешать сохранить остальное (сортировка устойчивая — порядок внутри группы прежний)
    is_ti = lambda n: SOURCES[n].get("kind") == "tinvest"   # noqa: E731
    order = {"macro": 1, "rusetfs": 1, "tinvest": 2, "iss": 3, "portfolios": 4, "bonds": 5, "indices": 6, "uk_logos": 7, "deposits": 8}
    names = sorted(names, key=lambda n: order.get(SOURCES[n].get("kind"), 0))
    failed = skipped = ti_tried = ti_failed = 0
    ctx: dict = {"budget_min": args.tinvest_budget}   # общий клиент T-Invest и список акций на прогон
    for name in names:
        spec = SOURCES[name]
        try:
            if is_ti(name):
                res = collect_tinvest(name, spec, ctx)
            elif spec.get("kind") == "rusetfs":
                res = collect_rusetfs(name, spec)
            elif spec.get("kind") == "iss":
                res = collect_symbol_stats(name, spec)
            elif spec.get("kind") == "portfolios":
                res = collect_portfolios(name, spec)
            elif spec.get("kind") == "bonds":
                res = collect_screener_bonds(name, spec)
            elif spec.get("kind") == "indices":
                res = collect_indices(name, spec)
            elif spec.get("kind") == "macro":
                res = collect_macro(name, spec)
            elif spec.get("kind") == "uk_logos":
                res = collect_uk_logos(name, spec)
            elif spec.get("kind") == "deposits":
                res = collect_deposits(name, spec)
            else:
                res = collect(name, spec)
            print(f"OK   {name}: {res['rows']} строк, до {res['last']}")
        except Skipped as e:
            skipped += 1
            res = {"ok": False, "skipped": True, "error": str(e)}
            print(f"SKIP {name}: {e}")
        except Exception as e:  # noqa: BLE001
            failed += 1
            ti_failed += is_ti(name)
            res = {"ok": False, "error": f"{type(e).__name__}: {e}"[:500], "where": _where(e)}
            print(f"FAIL {name}: {res['error']}", file=sys.stderr)
            traceback.print_exc(limit=2)
        ti_tried += is_ti(name) and not res.get("skipped")
        res["checked"] = _now()
        prev = status.get(name, {})
        if not res["ok"] and prev.get("last"):
            res["last"] = prev["last"]          # последние успешные данные остаются на сайте
        status[name] = res
        # после каждого источника: если job убьют по таймауту, уже собранное попадёт в коммит
        _write("status", status, indent=1)
    rus = status.get("rusetfs_funds") if "rusetfs_funds" in names else None
    if rus is not None and not rus.get("ok"):
        # отдельного правила для RusETFs в коде выхода нет: его сбой — обычный сбой источника.
        # Если собран хотя бы один другой источник (напр. ЦБ) — код 0, сайт работает на прежнем
        # rusetfs_funds.json; если RusETFs — единственный реально собиравшийся (--only rusetfs_funds,
        # или ЦБ тоже упал, а T-Invest пропущен без токена) — код 1 по общему правилу ниже
        print("::warning::RusETFs: справочник фондов не обновлён — " + _short(rus.get("error", "")))
    if ti_tried and ti_failed == ti_tried:
        print("::warning::T-Invest: все источники недоступны — " + _ti_reason(status))
    # код 1, если не удалось собрать ничего из того, что пытались собрать, или токен задан,
    # но упали все источники T-Invest (GitHub пришлёт уведомление); пропуск без токена — не сбой
    attempted = len(names) - skipped
    return 1 if (attempted and failed == attempted) or (ti_tried and ti_failed == ti_tried) else 0


def _short(err: str, n: int = 200) -> str:
    """Краткая причина для ::warning:: — первая строка текста ошибки, не длиннее n символов."""
    line = (str(err).strip().splitlines() or ["причина неизвестна"])[0]
    return line[:n] or "причина неизвестна"


def _where(e: BaseException) -> str:
    """Место ошибки для status.json (логи Actions не всегда доступны): последние 3 кадра «файл:строка функция»
    в пределах репозитория, без значений переменных."""
    frames = [f for f in traceback.extract_tb(e.__traceback__) if str(ROOT) in f.filename] or \
        traceback.extract_tb(e.__traceback__)
    return " <- ".join(f"{Path(f.filename).name}:{f.lineno} {f.name}" for f in reversed(frames[-3:]))


def _ti_reason(status: dict) -> str:
    """Причина сбоя всех источников T-Invest для предупреждения в GitHub (по текстам ошибок)."""
    errs = " ".join(str(v.get("error", "")) for k, v in status.items()
                    if SOURCES.get(k, {}).get("kind") == "tinvest" and isinstance(v, dict))
    if "TLS" in errs or "SSL" in errs or "CERTIFICATE" in errs.upper():
        return "нет доверия к TLS-сертификату (корневой сертификат Минцифры, TINVEST_CA_BUNDLE)"
    if "HTTP 401" in errs or "HTTP 403" in errs or "UNAUTHENTICATED" in errs.upper():
        return "токен отклонён (проверьте секрет TINVEST_TOKEN)"
    return "сеть или сервис (подробности в public/data/status.json)"


if __name__ == "__main__":
    sys.exit(main())
