"""Отчётность МСФО с официальных сайтов эмитентов, которых нет в ГИР БО: PDF по ссылкам из scripts/ir_sources.json."""
from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import subprocess
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Optional

import requests

from scripts import collect_issuers as ci

SOURCES = Path(__file__).resolve().parent / "ir_sources.json"
HEADERS = {"User-Agent": "FinServ-collector/1.0 (student project, github.com/rudnitskiyds-prog/invest-analytics)"}
_calls = [0]
PAUSE_S = 2.0   # между скачиваниями (источники — разные сайты, но по одному за раз)


def report_id(url: str) -> str:
    return "ir:" + hashlib.sha1(url.encode()).hexdigest()[:12]


def unpack_other(body: bytes) -> bytes:
    """RAR/7z (e-disclosure так тоже отдаёт файлы): внешняя утилита 7z или bsdtar. shortcut: без утилиты — пусто (отчёт пропускается), поставить 7-Zip."""
    tool = next((t for t in (shutil.which("7z"), shutil.which("7zz"), shutil.which("bsdtar"),
                             r"C:\Windows\System32\tar.exe") if t and os.path.exists(t)), None)
    if not tool:
        return b""
    with tempfile.TemporaryDirectory() as d:
        src = Path(d) / "a.bin"
        src.write_bytes(body)
        out = Path(d) / "out"
        out.mkdir()
        cmd = [tool, "x", f"-o{out}", "-y", str(src)] if "7z" in Path(tool).name else [tool, "-xf", str(src), "-C", str(out)]
        try:
            subprocess.run(cmd, capture_output=True, timeout=300, check=True)
        except (subprocess.SubprocessError, OSError):
            return b""
        pdfs = [f for f in out.rglob("*") if f.is_file() and f.suffix.lower() == ".pdf" and f.stat().st_size <= ci.MAX_UNZIPPED]
        return max(pdfs, key=lambda f: f.stat().st_size).read_bytes() if pdfs else b""


def download(url: str, dest: Path) -> Optional[Path]:
    """GET с честным User-Agent проекта (часть сайтов режет «python-requests»; браузер не имитируем); не PDF — None."""
    r = requests.get(url, headers=HEADERS, timeout=120)
    if r.status_code >= 500:   # shortcut: один повтор, у части сайтов 502 плавающий
        time.sleep(PAUSE_S)
        r = requests.get(url, headers=HEADERS, timeout=120)
    body = r.content
    if r.status_code == 200 and body[:2] == b"PK":   # e-disclosure отдаёт файлы в ZIP: берём самый большой PDF
        try:
            z = zipfile.ZipFile(io.BytesIO(body))
            pdfs = [i for i in z.infolist() if i.filename.lower().endswith(".pdf") and i.file_size <= ci.MAX_UNZIPPED]
            body = z.read(max(pdfs, key=lambda i: i.file_size)) if pdfs else b""
        except (zipfile.BadZipFile, ValueError):
            body = b""
    elif r.status_code == 200 and body[:4] in (b"Rar!", b"7z\xbc\xaf"):
        body = unpack_other(body)
    if r.status_code != 200 or not body.startswith(b"%PDF"):
        return None
    dest.write_bytes(body)
    return dest


def save_one(inn: str, it: dict) -> None:
    """Файл перечитывается с диска, меняется только ключ этого ИНН (файл пишут и другие сборщики); запись атомарная."""
    doc = json.loads(ci.OUT.read_text(encoding="utf-8"))
    doc["issuers"][inn] = it
    doc["issuers"] = dict(sorted(doc["issuers"].items(), key=lambda kv: kv[1].get("ticker") or kv[0]))
    tmp = ci.OUT.with_suffix(".json.ir.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, ci.OUT)


def collect_ir(issuers: dict, previous: dict, has_key: bool, force: bool, started: float, tmp: Path,
               sources: Optional[dict] = None, shares: Optional[dict] = None, save=None) -> None:
    """Дополняет issuers периодами из сайтов эмитентов. shares — {тикер: {sector}} для сектора."""
    sources = sources if sources is not None else json.loads(SOURCES.read_text(encoding="utf-8"))
    for inn, s in sources.items():
        if inn.startswith("_") or not s.get("reports"):
            continue
        try:
            it = issuers.get(inn) or {"periods": []}
            tickers = sorted(set(s.get("tickers") or [s["ticker"]]) | set(it.get("tickers") or []))
            it.update({"inn": inn, "name": s["name"], "ticker": s["ticker"], "tickers": tickers,
                       "sector": (shares or {}).get(s["ticker"], {}).get("sector", it.get("sector")),
                       "url": s["page"], "source": "сайт эмитента"})
            it.pop("gir_id", None)
            for k in ("prices", "last_price", "last_date"):
                it.setdefault(k, {} if k == "prices" else None)
            done = {p["report_id"] for p in it["periods"]}
            new, drop = [], set()
            for key, url in sorted(s["reports"].items()):
                rid = report_id(url)
                if not has_key or (rid in done and not force):
                    continue
                if time.time() - started > ci.BUDGET_S or _calls[0] >= int(os.environ.get("IR_MAX_REPORTS", "1000000")):
                    print(f"{s['ticker']}: бюджет времени исчерпан, {key} — в следующий раз")
                    continue
                local = Path(os.environ.get("IR_LOCAL_DIR", "")) / f"{rid[3:]}.pdf" if os.environ.get("IR_LOCAL_DIR") else None
                if local and local.is_file():   # файл скачан вручную/браузером (сайт режет скрипты по TLS): не удаляем
                    pdf, how_local = local, True
                else:
                    time.sleep(PAUSE_S)
                    how_local = False
                try:
                    pdf = pdf if how_local else download(url, tmp / f"{rid[3:]}.pdf")
                except requests.RequestException as e:   # сбой одного файла не прерывает остальные отчёты эмитента
                    print(f"{s['ticker']} {key}: сеть — {type(e).__name__} ({url})")
                    continue
                if pdf is None:
                    print(f"{s['ticker']} {key}: не PDF / не скачался ({url})")
                    continue
                _calls[0] += 1   # платный вызов модели; потолок расходов — IR_MAX_REPORTS
                x, how = ci.extract(pdf)
                if not how_local:
                    pdf.unlink(missing_ok=True)
                if not x:
                    print(f"{s['ticker']} {key}: модель не вернула данные (страницы: {how})")
                    continue
                ps = ci.report_periods(x, key, rid)
                if force:
                    drop.add(rid)
                new += ps
                print(f"{s['ticker']} {key}: " + ", ".join(f"{p['period']} {p['status']}" for p in ps)
                      + "".join(f"\n    {i}" for p in ps for i in p["issues"]))
            it["periods"] = ci.merge_periods([p for p in it["periods"] if p.get("report_id") not in drop], new)
            if any(not str(p["report_id"]).startswith("cbr:") for p in it["periods"]):
                it.pop("basis", None)   # есть МСФО: корень — МСФО, РСБУ-периоды ЦБ остаются только там, где МСФО нет
            if it["periods"]:
                issuers[inn] = it
                if save:
                    save(inn, it)   # после каждого эмитента: прерванный запуск не теряет оплаченные извлечения
        except Exception as e:  # noqa: BLE001 — сбой эмитента не трогает прежние данные
            print(f"{inn} {s.get('ticker')}: ошибка — {e}")


def main(argv=None) -> int:
    """Только свои ИНН из ir_sources.json: python -m scripts.collect_ir_reports [--only TICKER,…] [--force]."""
    import argparse
    import os as _os
    import tempfile
    ap = argparse.ArgumentParser()
    ap.add_argument("--only")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--no-prices", action="store_true")
    a = ap.parse_args(argv)
    only = {t.strip().upper() for t in (a.only or "").split(",") if t.strip()}
    src = {k: v for k, v in json.loads(SOURCES.read_text(encoding="utf-8")).items()
           if not k.startswith("_") and (not only or v["ticker"] in only)}
    prev = ci.load_previous()
    shares = {s["ticker"]: s for s in json.loads((ci.DATA / "tinvest_shares.json").read_text(encoding="utf-8"))["data"]}
    has_key = bool(_os.environ.get("YC_LLM_API_KEY", "").strip())
    issuers = {k: dict(v) for k, v in prev.items() if k in src}
    with tempfile.TemporaryDirectory(prefix="finserv_ir_") as d:
        collect_ir(issuers, prev, has_key, a.force, time.time(), Path(d), src, shares, save=save_one)
    if not a.no_prices:
        for inn, it in issuers.items():
            try:
                ci.update_prices(it)
                save_one(inn, it)
            except Exception as e:  # noqa: BLE001
                print(f"{it.get('ticker')}: цены не обновлены — {e}")
    st = [p for it in issuers.values() for p in it["periods"]]
    print(f"Эмитентов: {len(issuers)}, периодов: {len(st)}, ok: {sum(p['status'] == 'ok' for p in st)}, "
          f"на проверке: {sum(p['status'] == 'review' for p in st)}")
    return 0


if __name__ == "__main__":
    import sys
    sys.exit(main())
