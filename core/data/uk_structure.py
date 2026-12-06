"""Структура портфеля ПИФ из раскрытия на сайтах управляющих компаний (инвариант 4, исключение для УК).

Реестр PARSERS {название УК как в cbr_funds.json: функция}. Функция получает список фондов этой УК из
cbr_funds.json и возвращает {ISIN: {"source_url", "as_of": "YYYY-MM-DD"|None, "by_class", "by_sector",
"by_country", "by_currency", "top"}}; группа — [{"name", "pct"}] (проценты), отсутствующая группа — None.
Общее (get с паузой ≥ 1,2 с, User-Agent, TLS-проверка, name_key) — из core/data/uk_nav.py. Каждый адрес
перед запросом проверяется по robots.txt хоста (fetch); запрещённое не читается. Капчи и защиту от
ботов не обходим.

Источники (данные уже лежат в HTML страницы фонда, без отдельных API):
- Первая: блок «Структура активов фонда» — data-items (JSON) «Структура по секторам» и «10 крупных позиций».
- Альфа-Капитал: turbo-stream страницы, объект {date, assetTypes, issuers, industries}.
- ВИМ Инвестиции: data-chartdata («Структура активов», по секторам) и таблица «ТОП-10 Эмитентов».
- ААА (Газпромбанк): вкладки «Отраслевая структура» и «Топ-5 эмитентов».
- Промсвязь (ПСБ): const structureChartData (отрасли) и «Топ-5 эмитентов».
- Доверительная: «Структура» по отраслям (legendBlock).
- Солид: __NUXT_DATA__ (devalue), группы «Отрасли» и «Компании».
Названия страниц сопоставляются с cbr_funds.json по name_key (ISIN на страницах нет), см. _match.
"""
from __future__ import annotations

import html as _html
import json
import re
from typing import Callable
from urllib.robotparser import RobotFileParser

import requests

from core.data import uk_nav
from core.data.uk_nav import name_key

FAILED_KNOWN = {
    'ООО "РСХБ Управление Активами"': "данные только через /ajax/, запрещено robots.txt",
    'АО УК "БКС"': "bcs.ru отвечает 403 (защита от ботов) — не обходим",
    "ТКБ Инвестмент Партнерс (АО)": "robots.txt tkbip.ru: Disallow: /* — чтение страниц запрещено",
    "ООО «УК Райффайзен»": "robots.txt raiffeisen-capital.ru: Disallow: / — чтение запрещено",
    "ООО «УК «ДОХОДЪ»": "структура фонда подгружается скриптом (fundstructure/get); служебные пути /connectors/, /assets/*.php запрещены robots.txt",
    "ООО «Т-Капитал»": "на сайте структуры нет, только PDF «Отчёт о приросте имущества» без стабильного текстового формата",
    'АО УК "Ингосстрах - Инвестиции"': "страницы фондов рендерятся в браузере (Next.js), в HTML данных структуры нет; API не документирован",
    'ООО "УК "Атон-менеджмент"': "сертификат сайта не проходит проверку TLS (цепочка не в certifi) — проверку не отключаем",
    'ООО "УК "Финам Менеджмент"': "сертификат fdu.ru не проходит проверку TLS (GlobalSign R46 нет в certifi) — проверку не отключаем",
}

_robots: dict[str, RobotFileParser | None] = {}


def _allowed(url: str) -> bool:
    host = re.match(r"https?://[^/]+", url).group(0)
    if host not in _robots:
        try:
            rp = RobotFileParser()
            rp.parse(uk_nav.get(host + "/robots.txt").splitlines())
            _robots[host] = rp
        except requests.HTTPError as e:  # нет robots.txt (404) — ограничений нет
            if e.response is None or e.response.status_code != 404:
                raise
            _robots[host] = None
    rp = _robots[host]
    return rp is None or rp.can_fetch(uk_nav.USER_AGENT, url)


def fetch(url: str) -> str:
    if not _allowed(url):
        raise PermissionError(f"запрещено robots.txt: {url}")
    return uk_nav.get(url)


# ------------------------------------------------------------------ общее
def _links(base: str, page: str, pattern: str) -> list[str]:
    return sorted({base + p for p in re.findall(pattern, fetch(base + page))})


_BRAND = {"доверительная", "солид", "газпромбанк", "ааа", "псб", "атон"}


def _words(name: str) -> frozenset:
    return frozenset(w for w in name_key(name).split() if w not in _BRAND)


def _match(title: str, funds: list[dict]) -> str | None:
    """ISIN фонда по названию со страницы: равенство name_key, иначе равенство наборов слов без бренда УК."""
    for f in funds:
        if f.get("isin") and name_key(f["name"]) == name_key(title):
            return f["isin"]
    w = _words(title)
    hit = [f["isin"] for f in funds if f.get("isin") and w and _words(f["name"]) == w]
    return hit[0] if len(hit) == 1 else None


def _f(s) -> float:
    return float(str(s).replace("\xa0", "").replace(" ", "").replace("%", "").replace(",", "."))


def _iso(s: str | None) -> str | None:
    m = re.search(r"(\d\d)\.(\d\d)\.(\d{4})", s or "")
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None


def _grp(rows, drop=()) -> list[dict] | None:
    out = [{"name": _html.unescape(re.sub(r"\s+", " ", str(n))).strip(), "pct": round(_f(p), 4)}
           for n, p in rows if str(n).strip() and str(n).strip() not in drop]
    return out or None


def _title(h: str) -> str:
    t = re.search(r"<title>([^<]+)", h)
    return _html.unescape(t.group(1)) if t else ""


def _h1(h: str) -> str:
    m = re.search(r"<h1[^>]*>(.*?)</h1>", h, re.S)
    return _html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", m.group(1)))).strip() if m else ""


def _rec(url, as_of, **groups) -> dict | None:
    if not any(groups.values()):
        return None
    return {"source_url": url, "as_of": as_of, **{k: groups.get(k) for k in ("by_class", "by_sector", "by_country", "by_currency", "top")}}


# ------------------------------------------------------------------ парсеры УК
def parse_first(funds: list[dict]) -> dict:
    base, out = "https://www.first-am.ru", {}
    urls = _links(base, "/individuals/fund/arkhivnye-fondy", r'href="(/individuals/fund/[a-z0-9_-]+)"')
    for url in urls:
        h = fetch(url)
        i = h.find('id="structure"')
        isin = _match(_title(h).split("|")[0], funds)
        if i < 0 or not isin:
            continue
        s = h[i:i + 120000]
        kind, g = None, {}
        for m in re.finditer(r"<h4[^>]*>([^<]+)</h4>|data-items='([^']*)'", s):
            if m.group(1):
                kind = "by_sector" if "сектор" in m.group(1).lower() else "top" if "позиц" in m.group(1).lower() else None
            elif kind:
                g[kind] = _grp((r["name"], r["value"]) for r in json.loads(_html.unescape(m.group(2))))
                kind = None
        r = _rec(url, _iso((re.search(r"по состоянию на ([\d.]+)", s) or [None, None])[1]), **g)
        if r:
            out[isin] = r
    return out


def parse_alfa(funds: list[dict]) -> dict:
    base, out = "https://www.alfacapital.ru", {}
    urls = (_links(base, "/individual/pifs", r'href="(/individual/pifs/[\w-]+)"')
            + _links(base, "/qualified", r'href="(/qualified/(?:ipif|opif|zpif)[\w-]*)"'))
    for url in urls:
        h = fetch(url)
        isin = _match(_h1(h), funds)
        if not isin or "streamController" not in h:
            continue
        arr, val = uk_nav._turbo(h)
        try:
            k = next(i for i, x in enumerate(arr) if isinstance(x, dict) and f"_{arr.index('industries')}" in x)
        except (StopIteration, ValueError):
            continue
        d = val(k)
        r = _rec(url, d.get("date"),
                 by_class=_grp((x["name"], x["percentage"]) for x in d.get("assetTypes") or []),
                 by_sector=_grp((x["name"], x["percentage"]) for x in d.get("industries") or []),
                 top=_grp((x["name"], x["percentage"]) for x in d.get("issuers") or []))
        if r:
            out[isin] = r
    return out


def parse_vim(funds: list[dict]) -> dict:
    base, out = "https://www.wealthim.ru", {}
    for url in _links(base, "/products/pif/opif/", r'href="(/products/pif/opif/\w+/)"'):
        h = fetch(url)
        g = re.search(r"'GRAPH_FUNDS':\{'\d+':\{'ID':'\d+','NAME':'((?:[^'\\]|\\.)*)'", h)
        isin = _match(g.group(1).replace('\\"', '"'), funds) if g else None
        c = re.search(r"data-chartdata='([^']*)'", h)
        if not isin or not c:
            continue
        sector = _grp((x["label"], x["count"]) for x in json.loads(_html.unescape(c.group(1))))
        t = h.find("ТОП-10 Эмитентов")
        rows = re.findall(r'td-name-item">\s*<a[^>]*>([^<]+)</a>.*?<b>\s*([\d.,]+)\s*%</b>', h[t:t + 60000], re.S) if t > 0 else []
        r = _rec(url, _iso((re.search(r"Портфель фонда \(([\d.]+)", h) or [None, None])[1]),
                 by_sector=sector, top=_grp(rows[:10]))
        if r:
            out[isin] = r
    return out


def parse_aaa(funds: list[dict]) -> dict:
    base, out = "https://aaacapital.ru", {}
    urls = (_links(base, "/individual/pif/", r'href="(/individual/pif/[\w-]+/)"')
            + _links(base, "/bpif/", r'href="(/bpif/[\w-]+/)"'))
    for url in urls:
        h = fetch(url)
        i = h.find('id="struct"')
        isin = _match(_title(h).split(" - ")[0].replace("—", "–"), funds) or _match(_h1(h), funds)
        if i < 0 or not isin:
            continue
        s = h[i:i + 40000]
        sector = re.findall(r'structure-plate__title">([^<]*)</div>\s*<div class="structure-plate__desc"></div>\s*</div>\s*'
                            r'<div class="structure-plate__proc">\s*<div class="structure-plate__title">([\d,. ]+)%', s)
        top = re.findall(r'structure-item__title">([^<]*)</div>.*?structure-item__number">([\d,. ]+)%', s, re.S)
        r = _rec(url, _iso((re.search(r"Информация предоставлена на ([\d.]+)", s) or [None, None])[1]),
                 by_sector=_grp(sector), top=_grp(top, drop=("Прочие",)))
        if r:
            out[isin] = r
    return out


def parse_psb(funds: list[dict]) -> dict:
    base, out = "https://www.upravlyaem.ru", {}
    for url in _links(base, "/funds/", r'href="(/funds/[\w-]+/)"'):
        h = fetch(url)
        if 'id="fund-comp"' not in h:
            continue
        isin = _match(_h1(h), funds)
        c = re.search(r"const structureChartData=\[(.*?)\];", h, re.S)
        if not isin:
            continue
        sector = re.findall(r'name:"([^"]*)",y:([\d.]+)', c.group(1)) if c else []
        top = re.findall(r'issuers-item-name">([^<]*)</h4>.*?issuers-percent">([\d.,]+)%', h[h.find('id="fund-comp"'):], re.S)
        r = _rec(url, _iso((re.search(r"Данные по состоянию на ([\d.]+)", h) or [None, None])[1]),
                 by_sector=_grp(sector), top=_grp(top))
        if r:
            out[isin] = r
    return out


def parse_doverit(funds: list[dict]) -> dict:
    base, out = "https://entrustment.ru", {}
    for url in _links(base, "/catalog/", r'href="(/catalog/[\w-]+/)"'):
        h = fetch(url)
        isin = _match(_h1(h), funds)
        i = h.find("structureScheduleLegendBlock")
        if not isin or i < 0:
            continue
        rows = re.findall(r'<p class="text-large">([^<]+)</p>\s*</div>\s*<p class="text-large">([\d.,]+)%</p>', h[i:i + 20000])
        r = _rec(url, None, by_sector=_grp(rows))
        if r:
            out[isin] = r
    return out


def _nuxt(h: str):
    """__NUXT_DATA__ (devalue): плоский массив, значения-индексы -> объекты."""
    arr = json.loads(re.search(r'<script[^>]*id="__NUXT_DATA__"[^>]*>(.*?)</script>', h, re.S).group(1))

    def val(i):
        x = arr[i]
        if isinstance(x, dict):
            return {k: val(v) if isinstance(v, int) and v >= 0 else v for k, v in x.items()}
        if isinstance(x, list):
            if x and x[0] in ("Reactive", "ShallowReactive", "Ref"):
                return val(x[1])
            return [val(v) if isinstance(v, int) and v >= 0 else v for v in x]
        return x
    return arr, val


def parse_solid(funds: list[dict]) -> dict:
    base, out = "https://solid-mn.ru", {}
    for url in _links(base, "/", r'href="(/services/[\w-]+/)"'):
        h = fetch(url)
        if "__NUXT_DATA__" not in h:
            continue
        arr, val = _nuxt(h)
        g = {}
        for i, x in enumerate(arr):
            if isinstance(x, dict) and "title" in x and "items" in x and "code" in x:
                d = val(i)
                its = d.get("items")
                if d.get("title") in ("Отрасли", "Компании") and its and isinstance(its[0], dict) and "percent" in its[0]:
                    g["by_sector" if d["title"] == "Отрасли" else "top"] = _grp((x["name"], x["percent"]) for x in its)
        t = _h1(h) or _title(h).split("|")[0]
        isin = _match(t, funds) or _match(re.sub(r"(?i)^опиф\s*|^бпиф\s*", "", t), funds)
        if not isin:
            continue
        d = re.search(r"Обновлено\D{0,200}?(\d\d\.\d\d\.\d{4})", re.sub(r"<[^>]+>", " ", h))
        r = _rec(url, _iso(d.group(1)) if d else None, **g)
        if r:
            out[isin] = r
    return out


PARSERS: dict[str, Callable[[list[dict]], dict]] = {
    "АО УК «Первая»": parse_first,
    'ООО УК "Альфа-Капитал"': parse_alfa,
    "АО ВИМ Инвестиции": parse_vim,
    "АО «ААА Управление Капиталом»": parse_aaa,
    'ООО "УК ПРОМСВЯЗЬ"': parse_psb,
    "АО УК «Доверительная»": parse_doverit,
    "АО «СОЛИД Менеджмент»": parse_solid,
}
