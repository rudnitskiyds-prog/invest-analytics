"""Витрина вкладов: компактный формат deposits.json (pack_deposits / unpack_deposits в core/analytics/deposits.py,
unpackDeposits в web/lib/deposits.js) и локальные логотипы банков (core/data/bank_logos.py, web/img/banks/,
public/data/bank_logos.json). Сеть не нужна: HTTP-сессии фейковые, часы и паузы подменяются."""
from __future__ import annotations

import datetime as dt
import json
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from core.analytics import deposits as dep
from core.data import bank_logos as bl
from core.data import deposits_sources as ds
from scripts import collect_data as cd
from tests.test_deposits import _check_rows, _fixture_records, _fx, _rec, collector  # noqa: F401  (фикстура)

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public" / "data" / "deposits.json"
LOGO_INDEX = ROOT / "public" / "data" / "bank_logos.json"
WEB = ROOT / "web"
BANKS_DIR = WEB / "img" / "banks"
SOURCES_META = [{"id": k, "name": v["name"], "url": v["url"], "ok": True, "count": 0,
                 "updated": "2026-11-30T06:00:00+00:00", "error": None} for k, v in dep.SOURCE_META.items()]


def _raw_public() -> dict:
    if not PUBLIC.exists():
        pytest.skip("public/data/deposits.json ещё не собран")
    return json.loads(PUBLIC.read_text(encoding="utf-8"))


def _fixture_payload() -> dict:
    recs = [r for v in _fixture_records().values() for r in v]
    # дубль id (bank-start-91 / bank-start-91-2), эффективная ставка Сравни, источник со своей капитализацией,
    # ссылка на чужой хост, пустые булевы
    recs += [
        _rec("banki", "Банк", license="1"), _rec("banki", "Банк", license="2"),
        _rec("sravni", "Банк А", rate=0.12, capitalization="none"),
        _rec("banki", "Банк А", rate=0.10, capitalization="monthly"),
        _rec("finuslugi", "Банк А", rate=0.2, capitalization="none"),
    ]
    data = dep.merge_deposits(recs)
    data[0]["sources"][0]["url"] = "https://other.example/x?y=1"
    return {"updated": "2026-11-30T06:00:00+00:00", "region": "Москва", "sources": SOURCES_META, "data": data}


# ================================================================ pack / unpack
def test_pack_format_shape():
    packed = dep.pack_deposits(_fixture_payload())
    assert dep.PACK_FORMAT == 2
    assert list(packed) == ["format", "updated", "region", "sources", "banks", "strings", "fields", "rows"]
    assert packed["format"] == 2 and packed["fields"] == dep.PACK_FIELDS
    assert all(len(r) == len(dep.PACK_FIELDS) for r in packed["rows"])
    assert all(set(b) == {"name", "inn", "logo"} for b in packed["banks"])
    fi = {f: i for i, f in enumerate(dep.PACK_FIELDS)}
    for r in packed["rows"]:
        for f in ("replenish", "withdraw", "online", "new_clients_only", "rate_mismatch"):
            assert r[fi[f]] in (0, 1, None), (f, r)
        assert isinstance(r[fi["bank"]], int) and isinstance(r[fi["name"]], int)


def test_pack_unpack_roundtrip_fixtures():
    payload = _fixture_payload()
    back = dep.unpack_deposits(json.loads(json.dumps(dep.pack_deposits(payload), ensure_ascii=False)))
    assert back == payload
    _check_rows(back["data"])


def test_pack_unpack_roundtrip_public():
    raw = _raw_public()
    assert raw.get("format") == dep.PACK_FORMAT and "data" not in raw
    d = dep.unpack_deposits(raw)
    assert dep.pack_deposits(d) == raw                       # упаковка детерминирована, без потерь
    assert dep.unpack_deposits(dep.pack_deposits(d)) == d
    assert len(d["data"]) == len(raw["rows"])


def test_unpack_old_format_and_garbage():
    old = {"updated": "x", "region": "Москва", "sources": [], "data": [{"id": "a"}]}
    assert dep.unpack_deposits(old) is old
    for bad in (None, [], "x", 5):
        assert dep.unpack_deposits(bad) == {}


def test_pack_id_null_iff_default_id():
    payload = _fixture_payload()
    packed = dep.pack_deposits(payload)
    back = dep.unpack_deposits(packed)["data"]
    explicit = 0
    for raw_row, row in zip(packed["rows"], back):
        is_default = row["id"] == dep.default_id(row["bank"], row["name"], row["term_days"])
        assert (raw_row[0] is None) == is_default, row["id"]
        explicit += raw_row[0] is not None
    assert explicit >= 1                                    # «bank-start-91-2» хранится явно
    assert "bank-start-91-2" in {r["id"] for r in back}
    assert dep.default_id("Банк А", "Старт", 91) == "bank-a-start-91"


def test_pack_id_null_iff_default_public():
    raw = _raw_public()
    d = dep.unpack_deposits(raw)
    for raw_row, row in zip(raw["rows"], d["data"]):
        assert (raw_row[0] is None) == (row["id"] == dep.default_id(row["bank"], row["name"], row["term_days"])), row["id"]


def test_pack_source_urls_relative_to_source_host():
    payload = _fixture_payload()
    packed = dep.pack_deposits(payload)
    strings = packed["strings"]
    urls = [strings[e[1]] for r in packed["rows"] for e in r[dep.PACK_FIELDS.index("sources")]]
    assert "https://other.example/x?y=1" in urls            # чужой хост — полностью
    assert any(u.startswith("/") for u in urls)
    assert not any(u.startswith("https://www.banki.ru/") for u in urls)
    marks = [e[3] for r in packed["rows"] for e in r[dep.PACK_FIELDS.index("sources")] if len(e) > 3]
    assert "effective" in marks and set(marks) == {"effective"}      # sources[].capitalization больше не возникает


def test_public_file_size():
    assert PUBLIC.stat().st_size < 600 * 1024, PUBLIC.stat().st_size


def _node_unpack(tmp_path, obj):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node не найден")
    f = tmp_path / "packed.json"
    f.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    r = subprocess.run([node, str(ROOT / "tests" / "web" / "unpack_deposits_cli.mjs"), str(f)],
                       capture_output=True, text=True, timeout=60, cwd=ROOT)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_js_unpack_matches_python_fixtures(tmp_path):
    packed = dep.pack_deposits(_fixture_payload())
    assert _node_unpack(tmp_path, packed) == json.loads(json.dumps(dep.unpack_deposits(packed), ensure_ascii=False))


def test_js_unpack_matches_python_public(tmp_path):
    raw = _raw_public()
    assert _node_unpack(tmp_path, raw) == json.loads(json.dumps(dep.unpack_deposits(raw), ensure_ascii=False))


def test_js_unpack_old_format_passthrough(tmp_path):
    old = {"updated": "x", "region": "Москва", "sources": [], "data": [{"id": "a"}]}
    assert _node_unpack(tmp_path, old) == old


# ================================================================ sanitize_svg
SVG = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">{}</svg>'


def _clean(body: str) -> str:
    out = bl.sanitize_svg(SVG.format(body).encode())
    assert out is not None
    ET.fromstring(out)                                     # результат — корректный XML
    return out.decode()


def test_sanitize_keeps_harmless_svg():
    body = ('<defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs>'
            '<path d="M0 0h10v10z" fill="url(#g)"/><use xlink:href="#p"/><circle id="p" r="2" style="fill:#0f0"/>'
            '<image href="data:image/png;base64,iVBORw0KGgo="/><text>Банк</text>')
    out = _clean(body)
    for keep in ('viewBox="0 0 10 10"', "linearGradient", 'fill="url(#g)"', 'href="#p"', "fill:#0f0",
                 "data:image/png;base64", "Банк"):
        assert keep in out, keep


def test_sanitize_keeps_quoted_internal_url_reference():
    """fill="url('#g')" и url("#g") в <style> — ссылки внутри документа, как url(#g); вырезать их нельзя
    (логотип теряет заливку)."""
    out = _clean('<style>.a{fill:url("#g")}</style><path class="a" d="M0 0" fill="url(\'#g\')"/>')
    assert "url('#g')" in out or 'url(&apos;#g&apos;)' in out or "url(&#39;#g&#39;)" in out, out
    assert "<style" in out, out


@pytest.mark.parametrize("body,bad", [
    ('<script>alert(1)</script>', "alert"),
    ('<script xlink:href="https://evil.example/x.js"/>', "evil"),
    ('<html:script xmlns:html="http://www.w3.org/1999/xhtml">alert(1)</html:script>', "alert"),
    ('<rect onload="alert(1)" width="1"/>', "alert"),
    ('<rect OnClick="alert(1)" width="1"/>', "alert"),
    ('<a href="javascript:alert(1)"><rect width="1"/></a>', "javascript"),
    ('<a xlink:href="https://evil.example/"><rect width="1"/></a>', "evil"),
    ('<image href="https://evil.example/x.png"/>', "evil"),
    ('<image xlink:href="http://evil.example/x.png"/>', "evil"),
    ('<use href="https://evil.example/s.svg#a"/>', "evil"),
    ('<image href="data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4="/>', "svg+xml"),
    ('<image href="data:text/html,%3Cscript%3Ealert(1)%3C/script%3E"/>', "text/html"),
    ('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x<img src="https://evil.example/"/></div></foreignObject>',
     "evil"),
    ('<rect style="fill:url(https://evil.example/x)" width="1"/>', "evil"),
    ('<rect fill="url(http://evil.example/#a)" width="1"/>', "evil"),
    ('<style>@import url(https://evil.example/x.css);</style>', "evil"),
    ('<style>@import "https://evil.example/x.css";</style>', "evil"),
    ('<style>.a{background:url(https://evil.example/x)}</style>', "evil"),
    ('<iframe src="https://evil.example/"/>', "evil"),
    ('<embed src="https://evil.example/"/>', "evil"),
])
def test_sanitize_removes_active_and_external(body, bad):
    out = _clean(body)
    assert bad not in out, out
    assert "<script" not in out.lower() and "foreignobject" not in out.lower()


@pytest.mark.parametrize("body", [
    # SMIL-анимация подменяет href ссылки на javascript: (обход проверки атрибута href)
    '<a><set attributeName="href" to="javascript:alert(1)"/><rect width="10" height="10"/></a>',
    '<a><animate attributeName="xlink:href" values="javascript:alert(1)"/><rect width="10" height="10"/></a>',
    '<a><set attributeName="href" to="https://evil.example/"/><rect width="10" height="10"/></a>',
])
def test_sanitize_removes_animated_href(body):
    """Файл лежит на нашем хосте (web/img/banks/…): открытый напрямую SVG исполняет ссылки и анимации в нашем
    origin. Анимация атрибута href (set/animate с attributeName=href|xlink:href) — тот же внешний href."""
    out = _clean(body)
    assert "javascript" not in out and "evil" not in out, out


@pytest.mark.parametrize("text", [
    '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
    '<svg xmlns="http://www.w3.org/2000/svg"><text>&xxe;</text></svg>',
    '<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">'
    '<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]><svg xmlns="http://www.w3.org/2000/svg"><text>&c;</text></svg>',
    '<!DOCTYPE svg SYSTEM "https://evil.example/x.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>',
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" '
    '[<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg"/>',
    '<svg xmlns="http://www.w3.org/2000/svg"><!ENTITY x "y"></svg>',
])
def test_sanitize_rejects_doctype_entities(text):
    assert bl.sanitize_svg(text.encode()) is None


def test_sanitize_standard_doctype_removed():
    text = ('<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" '
            '"http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>')
    out = bl.sanitize_svg(text.encode())
    assert out is not None and b"DOCTYPE" not in out and b"rect" in out


@pytest.mark.parametrize("data", [
    b"", b"not xml", b"<html><body/></html>", b"<svg", "<svg>Банк</svg>".encode("cp1251"),
    b'<svg xmlns="http://www.w3.org/2000/svg">' + b"<rect/>" * 30000 + b"</svg>",     # > MAX_BYTES после очистки
])
def test_sanitize_rejects_non_svg_and_oversize(data):
    assert bl.sanitize_svg(data) is None


# ================================================================ файлы web/img/banks и справочник
_DIRTY = [
    re.compile(r"<\s*(?:[\w-]+:)?script", re.I), re.compile(r"foreignobject", re.I),
    re.compile(r"\son[a-z]+\s*=", re.I), re.compile(r"@import", re.I), re.compile(r"<!DOCTYPE|<!ENTITY", re.I),
    re.compile(r"url\(\s*['\"]?\s*(?:https?:|//|javascript:)", re.I), re.compile(r"javascript:", re.I),
    re.compile(r"""(?:^|\s)(?:xlink:)?href\s*=\s*["'](?!#|data:image/(?:png|jpe?g|webp|gif);)""", re.I),
    re.compile(r"""attributeName\s*=\s*["'](?:xlink:)?href""", re.I),
]
_SIG = {"png": b"\x89PNG\r\n\x1a\n", "jpg": b"\xff\xd8\xff", "webp": b"RIFF"}


def _logo_files():
    if not BANKS_DIR.is_dir():
        pytest.skip("web/img/banks ещё нет")
    return sorted(p for p in BANKS_DIR.iterdir() if not p.name.startswith("."))


def test_logo_files_clean_and_small():
    files = _logo_files()
    assert files
    for p in files:
        assert re.fullmatch(r"[a-z0-9-]+\.(svg|png|jpg|webp)", p.name), p.name
        data = p.read_bytes()
        assert 0 < len(data) <= bl.MAX_BYTES, (p.name, len(data))
        ext = p.suffix[1:]
        if ext == "svg":
            text = data.decode("utf-8")
            ET.fromstring(text)
            for rx in _DIRTY:
                assert not rx.search(text), (p.name, rx.pattern)
            assert bl.sanitize_svg(data) is not None, p.name
        else:
            assert data.startswith(_SIG[ext]), p.name


def test_logo_index_consistent():
    if not LOGO_INDEX.exists():
        pytest.skip("bank_logos.json ещё нет")
    idx = json.loads(LOGO_INDEX.read_text(encoding="utf-8"))
    items = idx["items"]
    files = {p.name for p in _logo_files()}
    for slug_, e in items.items():
        assert set(e) == {"src", "file", "fetched"}, slug_
        assert e["src"].startswith("https://"), slug_
        assert bl.LOCAL_RE.match(e["file"]) and e["file"] == f"img/banks/{slug_}.{e['file'].rsplit('.', 1)[1]}", slug_
        assert (WEB / e["file"]).is_file(), slug_
        dt.datetime.fromisoformat(e["fetched"])
    assert files == {Path(e["file"]).name for e in items.values()}, "файлы без записи в справочнике (или наоборот)"


def test_public_banks_logos_exist():
    raw = _raw_public()
    for b in raw["banks"]:
        if b["logo"] is not None:
            assert bl.LOCAL_RE.match(b["logo"]), b
            assert (WEB / b["logo"]).is_file(), b
            assert Path(b["logo"]).stem == dep.slug(b["name"]), b


# ================================================================ detect_ext / fetch_logo
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 20
JPG = b"\xff\xd8\xff\xe0" + b"\x00" * 20
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 20
SVG_OK = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>'


@pytest.mark.parametrize("ct,data,ext", [
    ("image/png", PNG, "png"), ("image/jpeg", JPG, "jpg"), ("image/jpg", JPG, "jpg"), ("image/webp", WEBP, "webp"),
    ("image/svg+xml", SVG_OK, "svg"), ("image/svg+xml; charset=utf-8", SVG_OK, "svg"), ("IMAGE/PNG", PNG, "png"),
    ("image/png", SVG_OK, None), ("image/svg+xml", PNG, None), ("image/jpeg", PNG, None), ("image/webp", PNG, None),
    ("text/html", SVG_OK, None), ("application/octet-stream", PNG, None), (None, PNG, None), ("image/gif", b"GIF89a", None),
])
def test_detect_ext(ct, data, ext):
    assert bl.detect_ext(ct, data) == ext


class _LogoResp:
    def __init__(self, status=200, ct="image/svg+xml", body=SVG_OK, chunk=16384):
        self.status_code = status
        self.headers = {"Content-Type": ct}
        self.body = body
        self.chunk = chunk

    def iter_content(self, n):
        for i in range(0, len(self.body), self.chunk):
            yield self.body[i:i + self.chunk]


class _LogoSession:
    def __init__(self, handler):
        self.handler = handler
        self.calls = []

    def get(self, url, **kw):
        self.calls.append((url, kw))
        r = self.handler(url)
        if isinstance(r, Exception):
            raise r
        return r


def test_fetch_logo_ok_and_sanitized():
    s = _LogoSession(lambda u: _LogoResp(body=SVG_OK.replace(b"<rect", b'<script>x</script><rect onload="x"')))
    ext, data = bl.fetch_logo(s, "https://cdn.example/a.svg")
    assert ext == "svg" and b"script" not in data and b"onload" not in data
    assert s.calls[0][1]["stream"] is True and s.calls[0][1]["timeout"] == bl.TIMEOUT


@pytest.mark.parametrize("url", ["http://cdn.example/a.svg", "//cdn.example/a.svg", "ftp://x", "", None, "img/banks/a.svg"])
def test_fetch_logo_requires_https(url):
    s = _LogoSession(lambda u: _LogoResp())
    with pytest.raises(ValueError):
        bl.fetch_logo(s, url)
    assert s.calls == []


def test_fetch_logo_refusals():
    cases = [
        _LogoResp(status=404),
        _LogoResp(ct="image/png", body=SVG_OK),                              # тип и сигнатура не совпадают
        _LogoResp(ct="text/html", body=b"<html/>"),
        _LogoResp(ct="image/png", body=PNG + b"\x00" * bl.MAX_BYTES, chunk=4096),   # больше лимита
        _LogoResp(body=b'<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg"/>'),
    ]
    for resp in cases:
        with pytest.raises(ValueError):
            bl.fetch_logo(_LogoSession(lambda u, r=resp: r), "https://cdn.example/a")


def test_fetch_logo_stops_reading_after_limit():
    read = []

    class Big(_LogoResp):
        def iter_content(self, n):
            for _ in range(1000):
                read.append(1)
                yield b"\x00" * 16384
    with pytest.raises(ValueError, match="КБ"):
        bl.fetch_logo(_LogoSession(lambda u: Big(ct="image/png")), "https://cdn.example/a.png")
    assert len(read) <= bl.MAX_BYTES // 16384 + 2


# ================================================================ update_logos
class _Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


@pytest.fixture
def logos_env(tmp_path, monkeypatch):
    clock = _Clock()
    monkeypatch.setattr(bl, "_clock", clock)
    monkeypatch.setattr(bl, "_sleep", lambda s: None)
    web = tmp_path / "web"
    web.mkdir()
    return web, tmp_path / "bank_logos.json", clock


NOW = dt.datetime(2026, 12, 1, 6, tzinfo=dt.timezone.utc)


def test_update_logos_downloads_and_caches(logos_env):
    web, idx, _ = logos_env
    s = _LogoSession(lambda u: _LogoResp(ct="image/png", body=PNG) if u.endswith(".png") else _LogoResp())
    wanted = {"bank-a": "https://cdn.example/a.svg", "bank-b": "https://cdn.example/b.png", "bank-c": None}
    out, stats = bl.update_logos(wanted, web, idx, session=s, now=NOW)
    assert out == {"bank-a": "img/banks/bank-a.svg", "bank-b": "img/banks/bank-b.png", "bank-c": None}
    assert stats == {"downloaded": 2, "cached": 0, "failed": 0, "skipped_budget": 0}
    assert (web / "img/banks/bank-a.svg").read_bytes().startswith(b"<svg")
    assert (web / "img/banks/bank-b.png").read_bytes() == PNG
    index = json.loads(idx.read_text())["items"]
    assert index["bank-a"] == {"src": "https://cdn.example/a.svg", "file": "img/banks/bank-a.svg",
                               "fetched": "2026-12-01T06:00:00+00:00"}
    assert not list(web.rglob(".*.tmp")) and not list(idx.parent.glob(".*.tmp"))

    # тот же день и через 29 дней — из кэша, без запросов
    for days in (0, 29):
        s.calls.clear()
        out2, st2 = bl.update_logos(wanted, web, idx, session=s, now=NOW + dt.timedelta(days=days))
        assert out2 == out and s.calls == [] and st2["cached"] == 2 and st2["downloaded"] == 0


def test_update_logos_refresh_after_30_days(logos_env):
    web, idx, _ = logos_env
    s = _LogoSession(lambda u: _LogoResp())
    wanted = {"bank-a": "https://cdn.example/a.svg"}
    bl.update_logos(wanted, web, idx, session=s, now=NOW)
    s.calls.clear()
    out, st = bl.update_logos(wanted, web, idx, session=s, now=NOW + dt.timedelta(days=30))
    assert len(s.calls) == 1 and st["downloaded"] == 1
    assert json.loads(idx.read_text())["items"]["bank-a"]["fetched"].startswith("2026-12-31")


def test_update_logos_refresh_on_url_change_and_format_change(logos_env):
    web, idx, _ = logos_env
    s = _LogoSession(lambda u: _LogoResp(ct="image/png", body=PNG) if u.endswith(".png") else _LogoResp())
    bl.update_logos({"bank-a": "https://cdn.example/a.svg"}, web, idx, session=s, now=NOW)
    s.calls.clear()
    out, st = bl.update_logos({"bank-a": "https://cdn.example/a-new.png"}, web, idx, session=s,
                              now=NOW + dt.timedelta(days=1))
    assert [c[0] for c in s.calls] == ["https://cdn.example/a-new.png"]
    assert out == {"bank-a": "img/banks/bank-a.png"} and st["downloaded"] == 1
    assert not (web / "img/banks/bank-a.svg").exists()                     # старый формат удалён
    assert json.loads(idx.read_text())["items"]["bank-a"]["src"] == "https://cdn.example/a-new.png"


def test_update_logos_failure_keeps_existing_file(logos_env):
    web, idx, _ = logos_env
    bl.update_logos({"bank-a": "https://cdn.example/a.svg"}, web, idx, session=_LogoSession(lambda u: _LogoResp()), now=NOW)
    before = (web / "img/banks/bank-a.svg").read_bytes()
    for err in (_LogoResp(status=503), ConnectionError("нет сети"), _LogoResp(ct="text/html", body=b"<html/>")):
        out, st = bl.update_logos({"bank-a": "https://cdn.example/a2.svg"}, web, idx,
                                  session=_LogoSession(lambda u, e=err: e), now=NOW + dt.timedelta(days=40))
        assert out == {"bank-a": "img/banks/bank-a.svg"} and st["failed"] == 1
        assert (web / "img/banks/bank-a.svg").read_bytes() == before
    # без прежнего файла — логотипа нет
    out, st = bl.update_logos({"bank-z": "https://cdn.example/z.svg"}, web, idx,
                              session=_LogoSession(lambda u: _LogoResp(status=404)), now=NOW)
    assert out == {"bank-z": None} and st["failed"] == 1


def test_update_logos_budget_stops_downloads(logos_env):
    web, idx, clock = logos_env

    def h(u):
        clock.t += 60                      # каждая загрузка «длится» минуту
        return _LogoResp()
    s = _LogoSession(h)
    wanted = {f"bank-{c}": f"https://cdn.example/{c}.svg" for c in "abcde"}
    out, st = bl.update_logos(wanted, web, idx, session=s, budget_s=150, now=NOW)
    assert st["downloaded"] == 3 and st["skipped_budget"] == 2 and len(s.calls) == 3
    assert sum(v is not None for v in out.values()) == 3
    # на следующий день докачиваются оставшиеся, скачанные — из кэша
    clock.t = 10_000
    s.calls.clear()
    out, st = bl.update_logos(wanted, web, idx, session=s, budget_s=150, now=NOW + dt.timedelta(days=1))
    assert st["cached"] == 3 and st["downloaded"] == 2 and all(out.values())


def test_update_logos_timeout_within_budget(logos_env):
    web, idx, clock = logos_env
    s = _LogoSession(lambda u: _LogoResp())
    bl.update_logos({"bank-a": "https://cdn.example/a.svg"}, web, idx, session=s, budget_s=5, now=NOW)
    assert s.calls[0][1]["timeout"] == 5


def test_update_logos_local_and_non_https_sources(logos_env):
    web, idx, _ = logos_env
    (web / "img/banks").mkdir(parents=True)
    (web / "img/banks/bank-a.svg").write_bytes(SVG_OK)
    s = _LogoSession(lambda u: _LogoResp())
    out, st = bl.update_logos({"bank-a": "img/banks/bank-a.svg", "bank-b": "img/banks/bank-b.svg",
                               "bank-c": "http://cdn.example/c.svg", "bank-d": "../../etc/passwd"},
                              web, idx, session=s, now=NOW)
    assert out == {"bank-a": "img/banks/bank-a.svg", "bank-b": None, "bank-c": None, "bank-d": None}
    assert s.calls == []


def test_update_logos_broken_index(logos_env):
    web, idx, _ = logos_env
    idx.write_text("{не json")
    out, st = bl.update_logos({"bank-a": "https://cdn.example/a.svg"}, web, idx,
                              session=_LogoSession(lambda u: _LogoResp()), now=NOW)
    assert out == {"bank-a": "img/banks/bank-a.svg"}
    assert "bank-a" in json.loads(idx.read_text())["items"]


# ================================================================ сборщик: логотипы и упаковка
def test_collector_downloads_logos_into_web_dir(collector, monkeypatch):
    state, run, path = collector
    sess = _LogoSession(lambda u: _LogoResp())
    monkeypatch.setattr(cd, "_deposits_session", lambda: sess)
    monkeypatch.setattr(bl, "_sleep", lambda s: None)
    code, d, status = run()
    assert code == 0
    _check_rows(d["data"], web_dir=path / "web")
    with_logo = {r["bank"]: r["bank_logo"] for r in d["data"] if r["bank_logo"]}
    assert with_logo and all(v == f"img/banks/{dep.slug(k)}.svg" for k, v in with_logo.items())
    assert all(u.startswith("https://") for u, _ in sess.calls)
    assert (path / "bank_logos.json").exists()
    st = status["deposits"]["logos"]
    assert st["downloaded"] == len(sess.calls) > 0 and st["with_logo"] == len(with_logo)
    # повторный прогон: логотипы из кэша, данные и updated те же
    sess.calls.clear()
    _, d2, status2 = run()
    assert sess.calls == [] and d2["data"] == d["data"] and d2["updated"] == d["updated"]
    assert status2["deposits"]["logos"]["cached"] == st["downloaded"]


def test_collector_logo_failures_do_not_break_step(collector, monkeypatch):
    state, run, path = collector
    monkeypatch.setattr(cd, "_deposits_session", lambda: _LogoSession(lambda u: ConnectionError("нет сети")))
    code, d, status = run()
    assert code == 0 and all(r["bank_logo"] is None for r in d["data"])
    assert status["deposits"]["logos"]["failed"] > 0


def test_collector_reads_old_format_previous_file(collector):
    """Переходный период: прошлый файл в старом формате (с data) — читается, при сбое источника его записи
    переносятся; новый файл пишется в компактном формате."""
    state, run, path = collector
    _, d1, _ = run()
    old = dict(d1)
    for s in old["sources"]:
        s["updated"] = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)).isoformat(timespec="seconds")
    (path / "deposits.json").write_text(json.dumps(old, ensure_ascii=False), encoding="utf-8")
    state["fail"] = {"banki"}
    _, d2, _ = run()
    assert d2["data"] == d1["data"]
    assert json.loads((path / "deposits.json").read_text())["format"] == dep.PACK_FORMAT


# ================================================================ белый список sanitize_svg (векторы критика)
XH = 'xmlns:h="http://www.w3.org/1999/xhtml"'


@pytest.mark.parametrize("body,bad", [
    (f'<h:meta {XH} http-equiv="refresh" content="0;url=https://evil.example/"/>', "evil"),
    (f'<h:form {XH} action="javascript:alert(1)"><h:input type="submit"/></h:form>', "javascript"),
    (f'<h:frame {XH} src="https://evil.example/"/>', "evil"),
    (f'<h:img {XH} src="https://evil.example/x.png"/>', "evil"),
    (f'<h:div {XH}><h:a href="https://evil.example/">x</h:a></h:div>', "evil"),
    ('<style><x/>@import url(https://evil.example/x.css);</style>', "evil"),
    ('<style>@imp<x/>ort url(https://evil.example/x.css);</style>', "evil"),
    ('<style>.a{fill:#f00}</style><style>.b{background:url(https://evil.example/x)}</style>', "evil"),
    ('<rect style="fill:u\\72l(https://evil.example/)" width="1"/>', "evil"),
    ('<style>.a{fill:u\\72l(https://evil.example/)}</style>', "evil"),
    ('<style>@\\69mport "https://evil.example/x.css";</style>', "evil"),
    ('<rect style="background:image-set(\'https://evil.example/x\' 1x)" width="1"/>', "evil"),
    ('<style>.a{background:image-set("https://evil.example/x" 1x)}</style>', "evil"),
    ('<rect style="width:expression(alert(1))" width="1"/>', "alert"),
    ('<rect style="behavior:url(#x)" width="1"/>', "behavior"),
    ('<rect style="fill:url(//evil.example/x)" width="1"/>', "evil"),
    ('<rect style="fill:URL(https://evil.example/x)" width="1"/>', "evil"),
    ('<a><set attributeName="href" to="javascript:alert(1)"/><rect width="1"/></a>', "javascript"),
    ('<rect width="1"><set attributeName="fill" to="url(https://evil.example/x)"/></rect>', "evil"),
    ('<filter id="f"><feImage href="https://evil.example/x.png"/></filter>', "evil"),
    ('<filter id="f"><feImage xlink:href="https://evil.example/x.png"/></filter>', "evil"),
    ('<rect xmlns:e="urn:evil" e:href="https://evil.example/" e:onload="alert(1)" width="1"/>', "evil"),
    ('<rect width="1"/><x:b xmlns:x="urn:x">x</x:b>evil-tail', "evil-tail"),
    ('<image width="1"/>', "<image"),                                       # image без допустимого href — удаляется
    ('<image href="https://evil.example/x.png" width="1"/>', "<image"),
    ('<use href="data:image/png;base64,AAAA"/>', "data:"),                  # data: — только у <image>
    ('<text><tspan onmouseover="alert(1)">x</tspan></text>', "alert"),
])
def test_whitelist_removes_vectors(body, bad):
    out = _clean(body)
    assert bad not in out, out


@pytest.mark.parametrize("body,keep", [
    ('<path d="M0 0" fill="url(\'#g\')"/>', "#g"),
    ('<path d="M0 0" fill="url(&quot;#g&quot;)"/>', "#g"),
    ('<use xlink:href="#g"/>', 'href="#g"'),
    ('<use href="#g"/>', 'href="#g"'),
    ('<style>.a{fill:url(#g)}</style>', "url(#g)"),
    ('<style>.a{fill:url("#g")}</style>', '#g'),
    ('<path d="M0 0" style="fill:url(#g);stroke:#000"/>', "url(#g)"),
    ('<text xml:space="preserve">Банк  </text>', "preserve"),
    ('<image width="1" xlink:href="data:image/png;base64,iVBORw0KGgo="/>', "data:image/png"),
    ('<image width="1" href="data:image/webp;base64,UklGRg=="/>', "data:image/webp"),
    ('<defs><radialGradient id="g"><stop offset="1" stop-color="red"/></radialGradient>'
     '<clipPath id="c"><rect width="1"/></clipPath><mask id="m"/></defs><g clip-path="url(#c)"/>', "radialGradient"),
    ('<filter id="f"><feGaussianBlur stdDeviation="1"/></filter>', "feGaussianBlur"),
    ('<title>Логотип</title>', "Логотип"),
])
def test_whitelist_keeps_safe(body, keep):
    out = _clean(body)
    assert keep in out, out


def test_style_nested_elements_flattened_to_text():
    out = _clean('<style>.a{fill:#f00}<x>.b{fill:#0f0}</x>.c{fill:#00f}</style>')
    root = ET.fromstring(out)
    style = root.find("{http://www.w3.org/2000/svg}style")
    assert style is not None and len(style) == 0
    assert all(r in style.text for r in (".a{fill:#f00}", ".b{fill:#0f0}", ".c{fill:#00f}"))


def test_root_must_be_svg_namespace():
    assert bl.sanitize_svg(b"<svg><rect/></svg>") is None                        # без пространства имён SVG
    assert bl.sanitize_svg(f'<h:svg {XH}/>'.encode()) is None


@pytest.mark.parametrize("css,ok", [
    ("fill:#f00", True), ("fill:url(#g)", True), ("fill:url( '#g' )", True), ('fill:url("#g")', True), ("", True),
    (None, True),
    ("fill:u\\72l(x)", False), ("background:image-set('a' 1x)", False), ("@import 'x'", False),
    ("width:expression(1)", False), ("behavior:url(#a)", False), ("background:javascript:alert(1)", False),
    ("fill:url(https://e/x)", False), ("fill:url(//e/x)", False), ("fill:url(data:image/png;base64,AA)", False),
    ("fill:URL(x.svg#a)", False), ("fill:url(#a) ; stroke:url(https://e/)", False),
])
def test_css_safe(css, ok):
    assert bl.css_safe(css) is ok


# ================================================================ update_logos: имена файлов, закрытие ответа
@pytest.mark.parametrize("slug_", ["../x", "a/b", "Bank-A", "bank_a", "", "-a", "a-", "банк", ".hidden"])
def test_update_logos_rejects_bad_slug(logos_env, slug_):
    web, idx, _ = logos_env
    s = _LogoSession(lambda u: _LogoResp())
    out, st = bl.update_logos({slug_: "https://cdn.example/a.svg"}, web, idx, session=s, now=NOW)
    assert out == {slug_: None} and s.calls == [] and st["downloaded"] == 0
    assert not [p for p in web.parent.rglob("*") if p.is_file() and p.suffix == ".svg"]


def test_update_logos_index_file_outside_dir_ignored(logos_env):
    web, idx, _ = logos_env
    (web / "secret.svg").write_bytes(SVG_OK)
    idx.write_text(json.dumps({"items": {"bank-a": {"src": "https://cdn.example/a.svg", "file": "../secret.svg",
                                                    "fetched": NOW.isoformat()}}}))
    s = _LogoSession(lambda u: _LogoResp(status=503))
    out, st = bl.update_logos({"bank-a": "https://cdn.example/a.svg"}, web, idx, session=s, now=NOW)
    assert out == {"bank-a": None} and st["failed"] == 1 and len(s.calls) == 1


class _ClosingResp(_LogoResp):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.closed = False

    def close(self):
        self.closed = True


@pytest.mark.parametrize("resp,ok", [
    (lambda: _ClosingResp(), True),
    (lambda: _ClosingResp(status=404), False),
    (lambda: _ClosingResp(ct="image/png", body=PNG + b"\x00" * bl.MAX_BYTES, chunk=4096), False),
    (lambda: _ClosingResp(ct="image/png", body=SVG_OK), False),
])
def test_fetch_logo_closes_response(resp, ok):
    r = resp()
    s = _LogoSession(lambda u: r)
    if ok:
        bl.fetch_logo(s, "https://cdn.example/a.svg")
    else:
        with pytest.raises(ValueError):
            bl.fetch_logo(s, "https://cdn.example/a.svg")
    assert r.closed is True


def test_fetch_logo_response_without_close():
    ext, _ = bl.fetch_logo(_LogoSession(lambda u: _LogoResp()), "https://cdn.example/a.svg")
    assert ext == "svg"


# ================================================================ повреждённый компактный файл
def _corrupt(mutate):
    packed = dep.pack_deposits(_fixture_payload())
    packed = json.loads(json.dumps(packed, ensure_ascii=False))
    mutate(packed)
    return packed


FI = {f: i for i, f in enumerate(dep.PACK_FIELDS)}
CORRUPTIONS = {
    "bank 999": lambda p: p["rows"][0].__setitem__(FI["bank"], 999),
    "bank -1": lambda p: p["rows"][0].__setitem__(FI["bank"], -1),
    "name -1": lambda p: p["rows"][0].__setitem__(FI["name"], -1),
    "name 999999": lambda p: p["rows"][0].__setitem__(FI["name"], 999_999),
    "condition -1": lambda p: p["rows"][0].__setitem__(FI["conditions"], [-1]),
    "source idx 999": lambda p: p["rows"][0][FI["sources"]][0].__setitem__(0, 999),
    "source idx -1": lambda p: p["rows"][0][FI["sources"]][0].__setitem__(0, -1),
    "source url -1": lambda p: p["rows"][0][FI["sources"]][0].__setitem__(1, -1),
    "source url 999999": lambda p: p["rows"][0][FI["sources"]][0].__setitem__(1, 999_999),
    "bank True": lambda p: p["rows"][0].__setitem__(FI["bank"], True),
    "bank str": lambda p: p["rows"][0].__setitem__(FI["bank"], "0"),
    "short row": lambda p: p["rows"][0].pop(),
    "rows not list": lambda p: p.__setitem__("rows", {"a": 1}),
    "banks not list": lambda p: p.__setitem__("banks", "x"),
    "source entry short": lambda p: p["rows"][0][FI["sources"]].__setitem__(0, [0]),
}


@pytest.mark.parametrize("name", list(CORRUPTIONS))
def test_unpack_corrupted_raises(name):
    packed = _corrupt(CORRUPTIONS[name])
    with pytest.raises(ValueError):
        dep.unpack_deposits(packed)


@pytest.mark.parametrize("name", ["bank 999", "bank -1", "source url -1", "condition -1", "short row"])
def test_js_unpack_corrupted_throws(tmp_path, name):
    """Повреждённый файл JS отвергает так же, как Python (unpack_deposits — ValueError)."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node не найден")
    f = tmp_path / "bad.json"
    f.write_text(json.dumps(_corrupt(CORRUPTIONS[name]), ensure_ascii=False), encoding="utf-8")
    r = subprocess.run([node, str(ROOT / "tests" / "web" / "unpack_deposits_cli.mjs"), str(f)],
                       capture_output=True, text=True, timeout=60, cwd=ROOT)
    assert r.returncode != 0 and "deposits.json" in r.stderr, (r.stdout[:200], r.stderr[-500:])


@pytest.mark.parametrize("name", ["bank 999", "source idx -1", "rows not list"])
def test_collector_corrupted_previous_is_no_previous(collector, name):
    state, run, path = collector
    (path / "deposits.json").write_text(json.dumps(_corrupt(CORRUPTIONS[name]), ensure_ascii=False), encoding="utf-8")
    code, d, status = run()                         # все источники живы — файл пересобран
    assert code == 0 and status["deposits"]["ok"] is True
    assert json.loads((path / "deposits.json").read_text())["format"] == dep.PACK_FORMAT
    _check_rows(d["data"], web_dir=path / "web")
    # повреждённый прошлый файл + упавший источник: переносить нечего, источник выпадает
    (path / "deposits.json").write_text(json.dumps(_corrupt(CORRUPTIONS[name]), ensure_ascii=False), encoding="utf-8")
    state["fail"] = {"finuslugi"}
    code, d2, status2 = run()
    assert code == 0
    src = {s["id"]: s for s in d2["sources"]}
    assert src["finuslugi"]["ok"] is False and src["finuslugi"]["count"] == 0 and src["finuslugi"]["updated"] is None
    assert not any(s["id"] == "finuslugi" for r in d2["data"] for s in r["sources"])


def test_collector_corrupted_previous_all_down_keeps_file(collector):
    state, run, path = collector
    bad = json.dumps(_corrupt(CORRUPTIONS["bank -1"]), ensure_ascii=False)
    (path / "deposits.json").write_text(bad, encoding="utf-8")
    state["fail"] = {"sravni", "banki", "finuslugi"}
    code = cd.main(["--only", "deposits"])
    assert code == 1 and (path / "deposits.json").read_text(encoding="utf-8") == bad


# ================================================================ via в компактном формате
def test_pack_via_column_roundtrip():
    payload = _fixture_payload()
    assert {r["via"] for r in payload["data"]} == {None, "finuslugi"}
    packed = dep.pack_deposits(payload)
    assert dep.PACK_FIELDS[-1] == "via" and dep.FIELDS[-1] == "via"
    vi = dep.PACK_FIELDS.index("via")
    assert {r[vi] for r in packed["rows"]} == {None, "finuslugi"}
    back = dep.unpack_deposits(packed)
    assert [r["via"] for r in back["data"]] == [r["via"] for r in payload["data"]]
    fu = [r for r in back["data"] if r["id"].endswith("-finuslugi")]
    assert fu and all(r["via"] == "finuslugi" for r in fu)


def test_unpack_format2_without_via_column(tmp_path):
    """Файл формата 2, записанный до появления via (fields без via, строки короче) — via = null."""
    packed = dep.pack_deposits(_fixture_payload())
    vi = packed["fields"].index("via")
    old = {**packed, "fields": [f for f in packed["fields"] if f != "via"],
           "rows": [r[:vi] + r[vi + 1:] for r in packed["rows"]]}
    back = dep.unpack_deposits(old)
    assert all(r["via"] is None for r in back["data"])
    assert [list(r) for r in back["data"]] == [dep.FIELDS] * len(back["data"])
    fresh = {k: v for k, v in dep.unpack_deposits(packed).items()}
    assert [{**r, "via": None} for r in fresh["data"]] == back["data"]
    assert _node_unpack(tmp_path, old) == json.loads(json.dumps(back, ensure_ascii=False))


def test_js_unpack_with_via_matches_python(tmp_path):
    packed = dep.pack_deposits(_fixture_payload())
    js = _node_unpack(tmp_path, packed)
    assert [r["via"] for r in js["data"]] == [r["via"] for r in dep.unpack_deposits(packed)["data"]]
