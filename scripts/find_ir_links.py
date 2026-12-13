"""Ищет прямые ссылки на PDF отчётности МСФО эмитентов, которых нет в issuers.json, и дополняет scripts/ir_sources.json.

Ссылки берутся со страниц сводных таблиц отчётности (поиск адресов), сами данные — только из PDF на сайте эмитента;
в issuers.json и на сайте источником указан эмитент. Ссылки на e-disclosure.ru берутся как есть (официальный портал раскрытия; запрос с честным User-Agent проекта, файл — ZIP с PDF).
Запуск: python -m scripts.find_ir_links [--only TICKER,…]
"""
from __future__ import annotations

import json
import re
import time
from html import unescape
from urllib.parse import urlparse

import requests

from scripts import collect_issuers as ci
from scripts.collect_ir_reports import SOURCES

TABLE = "https://smart-lab.ru/q/{t}/f/{k}/MSFO/"
PAUSE_S = 1.0


def parse_links(html: str, kind: str) -> dict:
    """{период: url} из строки «Финансовый отчёт»; kind 'y' → '2025', 'q' → только 2-й квартал как '2026-H1'."""
    head = re.search(r'class="header_row">(.*?)</tr>', html, re.S)
    row = re.search(r'<tr[^>]*field="report_url"[^>]*>(.*?)</tr>', html, re.S)
    if not head or not row:
        return {}
    cols = re.findall(r"<(?:td|th)[^>]*>(.*?)</(?:td|th)>", head.group(1), re.S)
    cells = re.findall(r"<(?:td|th)[^>]*>(.*?)</(?:td|th)>", row.group(1), re.S)
    cols, cells = cols[1:], cells[2:]   # в шапке название эмитента — одна ячейка, в строке — две: выравниваем по колонке графика
    out = {}
    for c, cell in zip(cols, cells):
        label = re.sub(r"<[^>]+>|\s+", "", c)
        m = re.search(r'href="(https?://[^"]+)"', cell)
        if not m:
            continue
        if kind == "y" and re.fullmatch(r"20\d\d", label):
            out[label] = unescape(unescape(m.group(1)))
        elif kind == "q" and (q := re.fullmatch(r"(20\d\d)Q2", label)):
            out[f"{q.group(1)}-H1"] = unescape(unescape(m.group(1)))
    return out


def fetch(t: str, kind: str) -> dict:
    r = requests.get(TABLE.format(t=t, k=kind), timeout=30)
    r.encoding = "cp1251" if "windows-1251" in r.headers.get("content-type", "").lower() else r.encoding
    return parse_links(r.text, kind) if r.status_code == 200 else {}


def main(argv=None) -> int:
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--only")
    ap.add_argument("--all", action="store_true", help="и эмитенты, которые уже есть в issuers.json (годы с 2021)")
    a = ap.parse_args(argv)
    only = {t.strip().upper() for t in (a.only or "").split(",") if t.strip()}
    src = json.loads(SOURCES.read_text(encoding="utf-8"))
    have = set() if a.all else {t for v in ci.load_previous().values() for t in (v.get("tickers") or [v.get("ticker")])}
    have |= {s["ticker"] for k, s in src.items() if not k.startswith("_")} if not a.all else set()
    shares = [s for s in json.loads((ci.DATA / "tinvest_shares.json").read_text(encoding="utf-8"))["data"]
              if s["ticker"] not in have and (not only or s["ticker"] in only)]
    by_inn: dict = {}
    for s in shares:
        inn, _typ, title = ci.iss_inn(s["isin"])
        if inn:
            g = by_inn.setdefault(inn, {"tickers": [], "title": title or s["name"]})
            g["tickers"].append(s["ticker"])
    added = 0
    for inn, g in by_inn.items():
        t = sorted(g["tickers"], key=len)[0]   # обыкновенная (короче) — тикер страницы
        reports = {**fetch(t, "y"), **fetch(t, "q")}
        time.sleep(PAUSE_S)
        reports = {k: u for k, u in reports.items() if int(k[:4]) >= 2021}
        print(f"{t}: {', '.join(sorted(reports)) or 'ссылок нет'}")
        if not reports:
            continue
        host = urlparse(next(iter(reports.values())))
        old = src.get(inn, {}).get("reports", {})   # вручную подобранные ссылки не затираем
        reports = {**reports, **old}
        src[inn] = {"ticker": t, "tickers": sorted(g["tickers"]), "name": g["title"],
                    "page": src.get(inn, {}).get("page") or f"{host.scheme}://{host.netloc}/", "reports": dict(sorted(reports.items()))}
        added += 1
    SOURCES.write_text(json.dumps(src, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Добавлено эмитентов: {added} из {len(by_inn)}")
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main())
