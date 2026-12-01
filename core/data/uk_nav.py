"""Стоимость пая и СЧА ПИФ из раскрытия на сайтах управляющих компаний (инвариант 4, второе исключение).

Реестр PARSERS {название УК как в cbr_funds.json: функция}. Функция получает список фондов этой УК
из cbr_funds.json и возвращает {ISIN: {"source_url", "nav": {date: стоимость пая}, "aum_rub", "nav_date"}}.
Читаются только страницы, разрешённые robots.txt (проверено вручную 02.12.2026; адреса без query-строк),
пауза PAUSE с между запросами, User-Agent USER_AGENT. Капчи и защиту от ботов не обходим.

Источники:
- Первая (first-am.ru): страница фонда, атрибут chart-fund-data (JSON: chartData[{date, price,
  net_assets}]) — вся история, дневная. Сопоставление — по названию фонда (<title>).
- Альфа-Капитал (alfacapital.ru): страница фонда, данные React Router (turbo-stream в
  streamController.enqueue): series[].daily[{date, price, nav}] — около 1,5 лет дневных значений
  (grouped — прорежённая история, не берём: дыры исказили бы месячные доходности). По названию (<h1>).
- ВИМ Инвестиции (wealthim.ru): страница фонда, объект arResultObj.GRAPH (DATE_ACTIVE_FROM,
  SHARE_COST, NET_ASSET_COST) — вся история, дневная. По названию (GRAPH_FUNDS.NAME).
- Т-Капитал (t-capital-funds.ru/statistics/): __REACT_QUERY_STATE__capital → getPortfolioDynamic,
  по ISIN; только два последних дня (fairPrice, nav) — история копится сборщиком день за днём.
- ДОХОДЪ (dohod.ru): страница фонда, блок «Данные на …» (цена пая, СЧА) и ISIN — HTML, только
  последнее значение (история грузится через /assets/…connectorweb.php, это запрещено robots.txt).
Не подключены (см. FAILED_KNOWN): РСХБ (данные только через /ajax/, запрещено robots.txt),
БКС (bcs.ru отвечает 403 «Доступ ограничен» — защита от ботов).
"""
from __future__ import annotations

import html as _html
import json
import os
import re
import tempfile
import time
from pathlib import Path
from typing import Callable

import requests

USER_AGENT = "FinServ-student-project"
PAUSE = 1.2
_REPO = Path(__file__).resolve().parents[2]
_session = requests.Session()
_session.headers["User-Agent"] = USER_AGENT
_last = [0.0]
_bundle: list[str] = []

FAILED_KNOWN = {
    'ООО "РСХБ Управление Активами"': "стоимость пая и СЧА отдаются только через /ajax/data.php — запрещено robots.txt",
    'АО УК "БКС"': "bcs.ru отвечает 403 (защита от ботов) — не обходим",
}


def _verify():
    """certifi + сертификат Минцифры (t-capital-funds.ru подписан российским УЦ); файл собирается один раз."""
    if not _bundle:
        import certifi
        ru = os.environ.get("ISS_CA_BUNDLE") or str(_REPO / "functions" / "iss-proxy" / "russian_trusted_ca.pem")
        fd, p = tempfile.mkstemp(suffix=".pem")
        with os.fdopen(fd, "w") as f:
            f.write(Path(certifi.where()).read_text() + "\n" + (Path(ru).read_text() if os.path.isfile(ru) else ""))
        _bundle.append(p)
    return _bundle[0]


def get(url: str) -> str:
    """GET с паузой ≥ PAUSE с между запросами и двумя повторами при сетевой ошибке / 5xx."""
    for attempt in range(3):
        wait = _last[0] + PAUSE - time.time()
        if wait > 0:
            time.sleep(wait)
        try:
            r = _session.get(url, timeout=40, verify=_verify())
        finally:
            _last[0] = time.time()
        if r.status_code < 500:
            r.raise_for_status()
            return r.text
        if attempt == 2:
            r.raise_for_status()
    raise RuntimeError("unreachable")


# ------------------------------------------------------------------ сопоставление по названию
_STOP = {"альфа", "капитал", "первая", "вим", "фонд", "фондом", "иис", "с", "опиф", "опифрфи", "пиф"}


def name_key(name: str) -> str:
    """Ключ названия: текст в первых кавычках «…»/"…" (если есть), без бренда УК и служебных слов."""
    m = re.search(r'[«"]([^»"]+)[»"]', name)
    s = (m.group(1) if m else name).lower().replace("ё", "е")
    words = re.findall(r"[a-zа-я0-9+]+", s)
    return " ".join(w for w in words if w not in _STOP)


def _by_name(funds: list[dict]) -> dict[str, str]:
    return {name_key(f["name"]): f["isin"] for f in funds if f.get("isin")}


def _num(s) -> float:
    return float(str(s).replace("\xa0", "").replace(" ", "").replace(",", "."))


def _rec(url, nav: dict, aum) -> dict:
    d = max(nav) if nav else None
    return {"source_url": url, "nav": nav, "nav_date": d, "aum_rub": aum}


def _links(base: str, page: str, pattern: str) -> list[str]:
    return sorted({base + p for p in re.findall(pattern, get(base + page))})


# ------------------------------------------------------------------ парсеры УК
def parse_first(funds: list[dict]) -> dict:
    base = "https://www.first-am.ru"
    keys, out = _by_name(funds), {}
    for url in _links(base, "/individuals/fund/arkhivnye-fondy", r'href="(/individuals/fund/[a-z0-9_-]+)"'):
        h = get(url)
        m = re.search(r"chart-fund-data='([^']*)'", h)
        t = re.search(r"<title>([^<|]+)", h)
        isin = keys.get(name_key(t.group(1))) if t else None
        if not m or not isin:
            continue
        rows = json.loads(_html.unescape(m.group(1))).get("chartData") or []
        nav = {r["date"][:10]: float(r["price"]) for r in rows if r.get("price")}
        last = max(rows, key=lambda r: r["date"]) if rows else {}
        out[isin] = _rec(url, nav, last.get("net_assets"))
    return out


def _turbo(h: str):
    """Декодер turbo-stream React Router: плоский массив, объекты {"_<индекс ключа>": индекс значения}."""
    arr = json.loads(json.loads(re.search(r'streamController\.enqueue\((".*?")\);', h, re.S).group(1)))

    def val(i):
        if not isinstance(i, int) or i < 0:
            return None
        x = arr[i]
        if isinstance(x, dict):
            return {arr[int(k[1:])]: val(v) for k, v in x.items()}
        if isinstance(x, list):
            return [val(j) for j in x]
        return x
    return arr, val


def parse_alfa(funds: list[dict]) -> dict:
    base = "https://www.alfacapital.ru"
    keys, out = _by_name(funds), {}
    urls = (_links(base, "/individual/pifs", r'href="(/individual/pifs/[\w-]+)"')
            + _links(base, "/qualified", r'href="(/qualified/(?:ipif|opif|zpif)[\w-]*)"'))
    for url in urls:
        h = get(url)
        t = re.search(r"<h1[^>]*>([^<]+)", h)
        isin = keys.get(name_key(_html.unescape(t.group(1)))) if t else None
        if not isin or "streamController" not in h:
            continue
        arr, val = _turbo(h)
        try:
            k = next(i for i, x in enumerate(arr) if isinstance(x, dict) and f"_{arr.index('daily')}" in x)
        except (StopIteration, ValueError):
            continue
        daily = val(k).get("daily") or []
        nav = {r["date"]: float(r["price"]) for r in daily if r.get("date") and r.get("price")}
        last = max(daily, key=lambda r: r["date"]) if daily else {}
        out[isin] = _rec(url, nav, last.get("nav"))
    return out


_VIM_ROW = re.compile(r"'DATE_ACTIVE_FROM':'(\d\d)\.(\d\d)\.(\d{4})','UNIT_TRUST':'\d+',"
                      r"'SHARE_COST':'([\d.,]+)','NET_ASSET_COST':'([\d.,]*)'")


def parse_vim(funds: list[dict]) -> dict:
    base = "https://www.wealthim.ru"
    keys, out = _by_name(funds), {}
    for url in _links(base, "/products/pif/opif/", r'href="(/products/pif/opif/\w+/)"'):
        h = get(url)
        g = re.search(r"'GRAPH_FUNDS':\{'\d+':\{'ID':'\d+','NAME':'((?:[^'\\]|\\.)*)'", h)
        isin = keys.get(name_key(g.group(1).replace('\\"', '"'))) if g else None
        if not isin:
            continue
        rows = _VIM_ROW.findall(h)
        nav = {f"{y}-{mo}-{d}": _num(p) for d, mo, y, p, _ in rows}
        aum = _num(rows[-1][4]) if rows and rows[-1][4] else None
        out[isin] = _rec(url, nav, aum)
    return out


def parse_tcapital(funds: list[dict]) -> dict:
    url = "https://t-capital-funds.ru/statistics/"
    h = get(url)
    st = json.loads(re.search(r'id="__REACT_QUERY_STATE__capital"[^>]*>(.*?)</script>', h, re.S).group(1))
    data = next(q["state"]["data"] for q in st["queries"] if q["queryKey"] == ["getPortfolioDynamic"])
    want, out = {f["isin"] for f in funds}, {}
    for f in data.get("funds") or []:
        if f.get("isin") not in want:
            continue
        met = {m["type"]: m for m in f.get("metrics") or []}
        nav, aum = {}, None
        for day in ("previousClosedDay", "lastClosedDay"):
            fp = (met.get("fairPrice") or {}).get(day)
            if fp:
                nav[fp["date"]] = _num(fp["value"])
        na = (met.get("nav") or {}).get("lastClosedDay")
        if na:
            aum = _num(na["value"])
        if nav:
            out[f["isin"]] = _rec(url, nav, aum)
    return out


def parse_dohod(funds: list[dict]) -> dict:
    base = "https://www.dohod.ru/"
    want, out = {f["isin"] for f in funds}, {}
    for url in _links(base, "individuals/mutual-funds/open-funds/",
                      r'href="/?(individuals/mutual-funds/open-funds/[\w-]+)"'):
        h = get(url)
        t = _html.unescape(re.sub(r"<[^>]+>", "|", re.sub(r"<script.*?</script>", "", h, flags=re.S)))
        t = re.sub(r"(\s*\|\s*)+", "|", t)
        isin = re.search(r"ISIN\|(RU[0-9A-Z]{10})", t)
        m = re.search(r"Данные на (\d\d)\.(\d\d)\.(\d{4})\|Цена пая\|([\d\s\xa0,]+)₽", t)
        a = re.search(r"Стоимость чистых активов\|[^|]*\|([\d\s\xa0,]+)₽", t)
        if not isin or not m or isin.group(1) not in want:
            continue
        d, mo, y, p = m.groups()
        out[isin.group(1)] = _rec(url, {f"{y}-{mo}-{d}": _num(p)}, _num(a.group(1)) if a else None)
    return out


PARSERS: dict[str, Callable[[list[dict]], dict]] = {
    "АО УК «Первая»": parse_first,
    'ООО УК "Альфа-Капитал"': parse_alfa,
    "АО ВИМ Инвестиции": parse_vim,
    "ООО «Т-Капитал»": parse_tcapital,
    "ООО «УК «ДОХОДЪ»": parse_dohod,
}
