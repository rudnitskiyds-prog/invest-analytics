"""
Загрузка вкладов с агрегаторов Сравни, Банки.ру и Финуслуги (с разрешения владельцев,
некоммерческое использование, ссылка на источник на сайте обязательна).

Открытого API у агрегаторов нет, поэтому читается JSON, который их страницы встраивают в HTML или
запрашивают сами (эндпоинты фронтенда), — не разметка HTML. Вызывается только сборщиком
scripts/collect_data.py раз в сутки; приложение читает public/data/deposits.json.

Разделение: функции *_from_html / *_rows / *_items — чистые (строка/словарь -> список сырых
вкладов), их можно проверять на фикстурах tests/fixtures/deposits/ без сети; fetch_* — сеть
(вежливо: пауза между запросами, таймауты, повторы на 429/5xx/сбой сети, не больше нескольких
десятков запросов на источник). Нормализация сырых вкладов — core/analytics/deposits.py.

Источники (регион — Москва, только рубли):
  * Сравни — список: POST https://www.sravni.ru/proxy-deposits/deposits (тот же запрос, что делает
    фронтенд: amount, currency, depositTypes, limit, offset, locationV2 = 1405113 — Москва,
    periodCodes); страница /vklady/ встраивает первые 20 карточек в <script id="__NEXT_DATA__">
    (props.initialReduxState.api.queries["deposits({…})"].data).
  * Банки.ру — GET https://www.banki.ru/products/deposits/api/group/moskva/ (постранично, per_page);
    страница /products/deposits/ встраивает первую страницу в data-module-options модуля
    offers-group-list-container (defaultOffersResults; город — по IP посетителя).
  * Финуслуги — вклады платформы: GET https://finuslugi.ru/deposits/api/proxy/new/api/v1/deposits/active;
    справочник банков (лицензия, БИК, логотип) — из чанков self.__next_f.push страницы /vklady.
    Справочник вкладов других банков (money_data/Deposits.json) не используется: на 30.11.2026
    его записи обновлялись последний раз в ноябре 2025 г. и расходятся со страницами вкладов.
"""
from __future__ import annotations

import html as html_lib
import json
import re
import time
from typing import Any, Callable, Optional

import requests

USER_AGENT = "Mozilla/5.0 (compatible; InvestAnalytics data collector; student project)"
TIMEOUT = 30
PAUSE = 1.5                       # пауза между запросами к одному источнику, с
SOURCE_BUDGET = 100.0             # общий бюджет времени на источник, с (шаг workflow «Вклады» — 10 мин)

SRAVNI_PAGE = "https://www.sravni.ru/vklady/"
SRAVNI_API = "https://www.sravni.ru/proxy-deposits/deposits"
SRAVNI_MOSCOW = "1405113"         # locationV2 Москвы
SRAVNI_AMOUNT = 500_000           # сумма, на которую Сравни считает ставку и доход
SRAVNI_LIMIT = 500
# None — срок, который Сравни выбирает сам (лучший); остальные — коды фильтра «Срок»
SRAVNI_PERIODS = (None, "oneMonth", "threeMonth", "sixMonth", "oneYear", "twoYear", "threeYear")

BANKI_PAGE = "https://www.banki.ru/products/deposits/"
BANKI_API = "https://www.banki.ru/products/deposits/api/group/moskva/"
BANKI_PER_PAGE = 100
BANKI_MAX_PAGES = 10

FINUSLUGI_PAGE = "https://finuslugi.ru/vklady"
FINUSLUGI_ACTIVE = "https://finuslugi.ru/deposits/api/proxy/new/api/v1/deposits/active"

_sleep: Callable[[float], None] = time.sleep        # подменяется в тестах
_clock: Callable[[], float] = time.monotonic


def _deadline() -> float:
    return _clock() + SOURCE_BUDGET


class DepositsSourceError(RuntimeError):
    """Источник вкладов недоступен или ответ не похож на ожидаемый."""


# ------------------------------------------------------------------ сеть
def _request(session: Any, method: str, url: str, *, what: str, retries: int = 2, backoff: float = 3.0,
             deadline: Optional[float] = None, **kw: Any) -> requests.Response:
    """HTTP-запрос с повторами на сбой сети, таймаут, 429 и 5xx (пауза backoff·2^n, ≤ 30 с);
    прочие 4xx — DepositsSourceError сразу. deadline (по _clock) — бюджет времени источника: после него
    новых попыток нет, таймаут запроса не выходит за бюджет. Проверка TLS не отключается."""
    headers = {"User-Agent": USER_AGENT, "Accept-Language": "ru-RU,ru;q=0.9", **kw.pop("headers", {})}
    last = ""
    for attempt in range(max(0, retries) + 1):
        if attempt:
            _sleep(min(30.0, backoff * 2 ** (attempt - 1)))
        timeout: float = TIMEOUT
        if deadline is not None:
            left = deadline - _clock()
            if left <= 1:
                raise DepositsSourceError(f"{what}: исчерпан бюджет времени источника ({SOURCE_BUDGET:g} с)"
                                          + (f"; последний сбой: {last}" if last else ""))
            timeout = min(TIMEOUT, left)
        try:
            r = session.request(method, url, headers=headers, timeout=timeout, **kw)
        except requests.exceptions.SSLError as e:
            raise DepositsSourceError(f"{what}: ошибка TLS: {str(e)[:200]}") from None
        except (requests.exceptions.ConnectionError, requests.exceptions.Timeout, OSError) as e:
            last = f"{type(e).__name__}: {str(e)[:200]}"
            continue
        code = int(getattr(r, "status_code", 0) or 0)
        if code == 429 or code >= 500:
            last = f"HTTP {code}"
            continue
        if code >= 400:
            raise DepositsSourceError(f"{what}: HTTP {code}")
        return r
    raise DepositsSourceError(f"{what}: нет ответа после {retries + 1} попыток ({last})")


def _json(r: requests.Response, what: str) -> Any:
    try:
        return r.json()
    except ValueError:
        raise DepositsSourceError(f"{what}: ответ не JSON") from None


# ------------------------------------------------------------------ Сравни
_NEXT_DATA = re.compile(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', re.S)


def sravni_payload_from_html(page: str) -> dict:
    """HTML страницы вкладов Сравни -> данные запроса списка из __NEXT_DATA__
    ({"data": [карточки], "total", "limit", "offset"}); нет — DepositsSourceError."""
    m = _NEXT_DATA.search(page or "")
    if not m:
        raise DepositsSourceError("Сравни: нет __NEXT_DATA__ на странице")
    try:
        nd = json.loads(m.group(1))
    except ValueError:
        raise DepositsSourceError("Сравни: __NEXT_DATA__ не JSON") from None
    queries = (((nd.get("props") or {}).get("initialReduxState") or {}).get("api") or {}).get("queries") or {}
    for key, q in queries.items():
        if key.startswith("deposits(") and isinstance(q, dict) and isinstance(q.get("data"), dict):
            return q["data"]
    raise DepositsSourceError("Сравни: в __NEXT_DATA__ нет запроса deposits(…)")


def sravni_items(payload: Any) -> list[dict]:
    """Ответ списка Сравни (эндпоинт или __NEXT_DATA__) -> карточки вкладов (payload["data"])."""
    items = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        raise DepositsSourceError("Сравни: в ответе нет списка data")
    return [x for x in items if isinstance(x, dict)]


def sravni_body(period: Optional[str], offset: int = 0) -> dict:
    """Тело POST-запроса списка (как у фронтенда Сравни): рубли, Москва, только вклады."""
    return {"amount": SRAVNI_AMOUNT, "currency": "rub", "depositTypes": ["deposit"], "limit": SRAVNI_LIMIT,
            "offset": offset, "locationV2": SRAVNI_MOSCOW, "periodCodes": [period] if period else []}


def fetch_sravni(session: Any = None) -> list[dict]:
    """Карточки вкладов Сравни по срокам SRAVNI_PERIODS (по запросу на срок; страница больше
    лимита — дозапрос со смещением, всего не больше 20 запросов, общий бюджет SOURCE_BUDGET).
    Первый же сбой прерывает цикл: если что-то уже получено — DepositsSourceError (неполный набор
    не публикуется, сборщик возьмёт записи Сравни из прошлого файла); если не получено ничего —
    карточки из __NEXT_DATA__ страницы (20 шт.)."""
    s = session if session is not None else requests.Session()
    deadline = _deadline()
    items: list[dict] = []
    errors: list[str] = []
    budget = 20
    for i, period in enumerate(SRAVNI_PERIODS):
        offset = 0
        while budget > 0:
            if i or offset:
                _sleep(PAUSE)
            budget -= 1
            try:
                r = _request(s, "POST", SRAVNI_API, what="Сравни", json=sravni_body(period, offset), deadline=deadline,
                             headers={"Accept": "application/json", "Origin": "https://www.sravni.ru",
                                      "Referer": SRAVNI_PAGE})
                payload = _json(r, "Сравни")
                chunk = sravni_items(payload)
            except DepositsSourceError as e:
                errors.append(str(e))
                break
            items.extend(chunk)
            total = int(payload.get("total") or 0)
            offset += len(chunk)
            if not chunk or offset >= total:
                break
        if errors:
            break
    if items and errors:
        raise DepositsSourceError(f"{errors[-1]} (получена только часть сроков — набор не публикуется)")
    if items:
        return items
    _sleep(PAUSE)
    r = _request(s, "GET", SRAVNI_PAGE, what="Сравни (страница)", deadline=deadline)
    try:
        return sravni_items(sravni_payload_from_html(r.text))
    except DepositsSourceError as e:
        raise DepositsSourceError(f"{e}; эндпоинт: {errors[-1] if errors else 'нет данных'}") from None


# ------------------------------------------------------------------ Банки.ру
_MODULE = re.compile(r'<div[^>]*\sdata-module="([^"]*)"[^>]*\sdata-module-options="([^"]*)"', re.S)


def banki_payload_from_html(page: str) -> dict:
    """HTML страницы вкладов Банки.ру -> параметры модуля offers-group-list-container
    ({"defaultFormData": {…, "city"}, "defaultOffersResults": {"results": [группы], "totalCount"}})."""
    for m in _MODULE.finditer(page or ""):
        if "offers-group-list" in m.group(1):
            try:
                return json.loads(html_lib.unescape(m.group(2)))
            except ValueError:
                raise DepositsSourceError("Банки.ру: data-module-options не JSON") from None
    raise DepositsSourceError("Банки.ру: на странице нет модуля списка вкладов")


def banki_rows(payload: Any) -> list[dict]:
    """Ответ Банки.ру -> строки вкладов (deposit_result_rows всех групп-банков).
    Понимает JSON эндпоинта ({"grouped_table": […]}) и параметры модуля страницы
    ({"defaultOffersResults": {"results": […]}})."""
    if not isinstance(payload, dict):
        raise DepositsSourceError("Банки.ру: ответ не объект")
    groups = payload.get("grouped_table")
    if groups is None:
        groups = (payload.get("defaultOffersResults") or {}).get("results")
    if not isinstance(groups, list):
        raise DepositsSourceError("Банки.ру: в ответе нет списка групп")
    return [r for g in groups if isinstance(g, dict)
            for r in g.get("deposit_result_rows") or [] if isinstance(r, dict)]


def banki_params(page: int) -> dict:
    """Параметры запроса выдачи (как у фронтенда): рубли, все сроки и суммы, без накопительных счетов."""
    return {"amount": 0, "currency": "RUB", "period": 0, "special[]": "0", "top_hundred_place": 0, "type": 0,
            "exclude_special[]": "8", "is_fair_rate": 1, "segmentation_page": "deposits_main",
            "sort": "popular", "order": "desc", "per_page": BANKI_PER_PAGE, "page": page, "is_main_page": 1}


def fetch_banki(session: Any = None) -> list[dict]:
    """Все строки выдачи Банки.ру по Москве: страницы эндпоинта group/moskva, пока не покрыт total
    (не больше BANKI_MAX_PAGES запросов)."""
    s = session if session is not None else requests.Session()
    deadline = _deadline()
    rows: list[dict] = []
    for page in range(1, BANKI_MAX_PAGES + 1):
        if page > 1:
            _sleep(PAUSE)
        r = _request(s, "GET", BANKI_API, what="Банки.ру", params=banki_params(page), deadline=deadline,
                     headers={"Accept": "application/json", "X-Requested-With": "XMLHttpRequest",
                              "Referer": BANKI_PAGE})
        payload = _json(r, "Банки.ру")
        chunk = payload.get("grouped_table") if isinstance(payload, dict) else None
        rows.extend(banki_rows(payload))
        total = int(payload.get("total") or 0)
        if not chunk or page * BANKI_PER_PAGE >= total:
            break
    return rows


# ------------------------------------------------------------------ Финуслуги
_FLIGHT = re.compile(r"self\.__next_f\.push\((\[.*?\])\)</script>", re.S)


def flight_text(page: str) -> str:
    """Склеенный текст чанков self.__next_f.push([1, "…"]) страницы Next.js (app router)."""
    out = []
    for m in _FLIGHT.finditer(page or ""):
        try:
            a = json.loads(m.group(1))
        except ValueError:
            continue
        if len(a) > 1 and isinstance(a[1], str):
            out.append(a[1])
    return "".join(out)


def _json_values(text: str, key: str):
    """JSON-значения после каждого «"key":» в тексте (raw_decode); нераспознанные пропускаются."""
    dec = json.JSONDecoder()
    for m in re.finditer(re.escape(f'"{key}":'), text):
        try:
            val, _ = dec.raw_decode(text, m.end())
        except ValueError:
            continue
        yield val


def finuslugi_banks_from_html(page: str) -> list[dict]:
    """HTML страницы /vklady Финуслуг -> справочник банков ("banks": [{id, name, license, bic, bics,
    logo_mob, legal_entities, …}]) из чанков Next.js; нет — DepositsSourceError."""
    for banks in _json_values(flight_text(page), "banks"):
        if isinstance(banks, list) and banks and isinstance(banks[0], dict) and "license" in banks[0]:
            return [b for b in banks if isinstance(b, dict)]
    raise DepositsSourceError("Финуслуги: на странице нет справочника банков")


def finuslugi_products(payload: Any) -> list[dict]:
    """Ответ /api/v1/deposits/active -> продукты (payload["products"])."""
    items = payload.get("products") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        raise DepositsSourceError("Финуслуги: в ответе нет списка products")
    return [x for x in items if isinstance(x, dict)]


def fetch_finuslugi(session: Any = None) -> tuple[list[dict], list[dict]]:
    """(продукты платформы, справочник банков). Сбой справочника — не сбой источника
    (склейка с другими источниками тогда — только по названию банка)."""
    s = session if session is not None else requests.Session()
    deadline = _deadline()
    r = _request(s, "GET", FINUSLUGI_ACTIVE, what="Финуслуги", deadline=deadline, headers={"Accept": "application/json",
                                                                       "Referer": FINUSLUGI_PAGE})
    products = finuslugi_products(_json(r, "Финуслуги"))
    _sleep(PAUSE)
    try:
        banks = finuslugi_banks_from_html(_request(s, "GET", FINUSLUGI_PAGE, what="Финуслуги (страница)", deadline=deadline).text)
    except DepositsSourceError:
        banks = []
    return products, banks
