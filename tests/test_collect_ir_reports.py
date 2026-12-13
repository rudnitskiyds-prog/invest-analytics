"""Сбор МСФО с сайтов эмитентов: без сети (скачивание и модель подменены)."""
import time
from pathlib import Path

from scripts import collect_ir_reports as m

COL = {"flow_end": "2025-12-31", "flow_months": 12, "balance_end": "2025-12-31", "revenue": 100, "total_assets": 50,
       "total_liabilities": 30, "equity_total": 20, "equity_parent": 20}
ANS = {"unit": "млн", "currency": "RUB", "shares_unit": "млн", "columns": [COL, {**COL, "flow_end": "2024-12-31",
                                                                                 "balance_end": "2024-12-31"}]}
SRC = {"1": {"ticker": "TST", "name": "ПАО «Тест»", "page": "https://x/ir", "reports": {"2025": "https://x/a.pdf"}}}


def run(monkeypatch, tmp_path, ans, issuers=None, **kw):
    monkeypatch.setattr(m, "PAUSE_S", 0)
    monkeypatch.setattr(m, "download", lambda u, d: d)
    monkeypatch.setattr(m.ci, "extract", lambda p: (ans, "текст"))
    issuers = {} if issuers is None else issuers
    m.collect_ir(issuers, {}, True, False, time.time(), tmp_path, SRC, {"TST": {"sector": "it"}}, **kw)
    return issuers


def test_collect_ok(monkeypatch, tmp_path):
    it = run(monkeypatch, tmp_path, ANS)["1"]
    assert (it["source"], it["url"], it["sector"], "gir_id" in it) == ("сайт эмитента", "https://x/ir", "it", False)
    assert [(p["period"], p["status"], p["report_id"]) for p in it["periods"]] == \
        [("2024", "ok", m.report_id("https://x/a.pdf")), ("2025", "ok", m.report_id("https://x/a.pdf"))]


def test_foreign_currency_goes_to_review(monkeypatch, tmp_path):
    it = run(monkeypatch, tmp_path, {**ANS, "currency": "XYZ"})["1"]
    assert {p["status"] for p in it["periods"]} == {"review"}


def test_cache_by_report_id(monkeypatch, tmp_path):
    issuers = run(monkeypatch, tmp_path, ANS)
    calls = []
    monkeypatch.setattr(m.ci, "extract", lambda p: calls.append(p) or (ANS, ""))
    m.collect_ir(issuers, {}, True, False, time.time(), tmp_path, SRC)
    assert calls == []


def test_not_pdf_keeps_old_data(monkeypatch, tmp_path):
    monkeypatch.setattr(m, "PAUSE_S", 0)
    monkeypatch.setattr(m, "download", lambda u, d: None)
    issuers = {}
    m.collect_ir(issuers, {}, True, False, time.time(), tmp_path, SRC)
    assert issuers == {}


def test_save_one_touches_only_own_key(monkeypatch, tmp_path):
    f = tmp_path / "issuers.json"
    f.write_text('{"issuers":{"2":{"ticker":"B"}}}', encoding="utf-8")
    monkeypatch.setattr(m.ci, "OUT", f)
    m.save_one("1", {"ticker": "A"})
    assert list(__import__("json").loads(f.read_text(encoding="utf-8"))["issuers"]) == ["1", "2"]


def test_download_error_does_not_abort_issuer(monkeypatch, tmp_path):
    import requests
    from scripts import collect_ir_reports as ir
    calls = []

    def fake(url, dest):
        calls.append(url)
        if len(calls) == 1:
            raise requests.ConnectionError("reset")
        return None
    monkeypatch.setattr(ir, "download", fake)
    monkeypatch.setattr(ir, "PAUSE_S", 0)
    src = {"1": {"ticker": "TST", "name": "T", "page": "https://x/", "reports": {"2021": "https://x/a", "2022": "https://x/b"}}}
    ir.collect_ir({}, {}, True, False, __import__("time").time(), tmp_path, src, {})
    assert len(calls) == 2


def test_unpack_other_without_tool_returns_empty(monkeypatch):
    monkeypatch.setattr(m.shutil, "which", lambda n: None)
    monkeypatch.setattr(m.os.path, "exists", lambda p: False)
    assert m.unpack_other(b"Rar!x") == b""
