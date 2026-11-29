"""Импорт блога (scripts/import_blog.py): синтетический html офлайн + проверка закоммиченного blog.json."""
import base64
import io
import json
import re

import pytest
from PIL import Image

from core.config import ROOT
from scripts import import_blog as ib


def _webp(w, h, color):
    b = io.BytesIO()
    Image.new("RGB", (w, h), color).save(b, "WEBP")
    return base64.b64encode(b.getvalue()).decode()


EVIL = ('<p onclick="x()">Текст <a href="javascript:alert(1)">bad</a> <a href="https://cbr.ru/x">ok</a> '
        '<a href="data:text/html,1">d</a><script>alert(1)</script><style>p{}</style> <b style="color:red">b</b></p>'
        '<table><tr><td class="evil num">1</td></tr></table><h3>H</h3>')


def _src(extra_post=False):
    cards = ""
    pages = ""
    for i, slug in enumerate(["a-1", "b-2"] + (["c-3"] if extra_post else [])):
        cards += (f'<article class="card{" featured" if i == 0 else ""}" data-topic="fx"><a class="card-link" href="#{slug}">'
                  f'<span class="art fx" aria-hidden="true"></span><div class="card-body"><div class="meta"><span class="topic">Валюта</span>'
                  f'<span>1–7 ноября 2026</span></div><h2 class="card-title">T {slug}</h2><p class="card-description">D {slug}</p></div></a></article>')
        pages += (f'<article class="article" id="{slug}"><h1>T {slug}</h1><p class="deck">Лид</p><dl class="figures">'
                  f'<div><dt>Курс</dt><dd>1 ₽</dd></div></dl><div class="copy">{EVIL}</div><section class="sources"><h2>Первичные источники</h2>'
                  f'<ul><li><a href="https://cbr.ru/">ЦБ</a></li><li>Закон № 1</li></ul></section></article>')
    return (f'<style>:root{{--cover-sheet: url("data:image/webp;base64,{_webp(300, 200, "red")}");'
            f'--literacy-sheet: url("data:image/webp;base64,{_webp(200, 200, "blue")}");}}'
            '.fx { --x: 0%; --y: 12%; }</style><body><button data-filter="all">Все</button>'
            f'<button data-filter="fx">Валюта</button><div class="feed">{cards}</div>{pages}</body>')


def test_synthetic_import_sanitizes_and_is_deterministic(tmp_path):
    doc = ib.parse_blog(_src())
    ib.validate(doc, expected=2)
    p = doc["posts"][0]
    assert p["slug"] == "a-1" and p["featured"] and not doc["posts"][1]["featured"]
    assert p["topic_label"] == "Валюта" and p["date_label"] == "1–7 ноября 2026" and p["lead"] == "Лид"
    assert p["figures"] == [{"label": "Курс", "value": "1 ₽"}]
    assert p["sources"] == [{"title": "ЦБ", "url": "https://cbr.ru/"}, {"title": "Закон № 1", "url": None}]
    b = p["body_html"]
    assert not ib.DANGER.search(b) and "alert" not in b and "style" not in b and "javascript" not in b
    assert '<a href="https://cbr.ru/x" rel="noopener noreferrer" target="_blank">ok</a>' in b
    assert '<td class="num">1</td>' in b and "<table>" in b and "<h3>H</h3>" in b and "<b>b</b>" in b
    assert doc["topics"] == [{"id": "fx", "label": "Валюта"}] and p["read_min"] == 1


def test_write_deterministic_and_atomic(tmp_path, monkeypatch):
    monkeypatch.setattr(ib, "EXPECTED_POSTS", 2)
    d, i = tmp_path / "blog.json", tmp_path / "img"
    ib.write(_src(), d, i)
    first = {p: p.read_bytes() for p in [d, *i.iterdir()]}
    ib.write(_src(), d, i)
    assert first == {p: p.read_bytes() for p in [d, *i.iterdir()]}
    assert {p.name for p in i.iterdir()} == {"cover-sheet.webp", "literacy-sheet.webp", "a-1.webp", "b-2.webp"}
    assert not list(tmp_path.rglob(".blog-tmp-*"))
    with pytest.raises(ValueError):                       # 3 поста вместо ожидаемых 2 — запись не начинается
        ib.write(_src(extra_post=True), tmp_path / "x.json", tmp_path / "ximg")
    assert not (tmp_path / "x.json").exists()


@pytest.mark.parametrize("mut", [
    lambda d: d["posts"].append(dict(d["posts"][0])),                       # дубль slug
    lambda d: d["posts"][1].__setitem__("body_html", "<p>x</p><script>1</script>"),
    lambda d: d["posts"][1].__setitem__("body_html", '<p onclick="1">x</p>'),
    lambda d: d["posts"][1]["sources"].append({"title": "x", "url": "http://a.ru"}),
    lambda d: d["posts"][1].__setitem__("title", " "),
])
def test_validate_rejects(mut):
    doc = ib.parse_blog(_src())
    mut(doc)
    with pytest.raises(ValueError):
        ib.validate(doc, expected=None)


def test_crop_matches_css_background_position():
    sheet = base64.b64decode(_webp(1536, 1024, "red"))
    im = Image.open(io.BytesIO(ib.crop_cover(sheet, "cover", "50%", "86%")))
    assert im.size == (512, 301)


# ---- закоммиченные данные
DOC = json.loads((ROOT / "public" / "data" / "blog.json").read_text(encoding="utf-8"))


def test_committed_blog():
    assert DOC["source"] == "FinServ" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", DOC["updated"])
    assert len(DOC["posts"]) == 13
    ib.validate(DOC)
    for p in DOC["posts"]:
        assert not re.search(r"<(script|style|iframe|img)\b|\bon\w+=|javascript:", p["body_html"], re.I)
        c = p["cover"]
        assert (ROOT / "web" / c["file"]).is_file() and (ROOT / "web" / "img" / "blog" / f"{c['sheet']}-sheet.webp").is_file()
        assert (ROOT / "web" / c["file"]).stat().st_size <= 60_000
        assert 1 <= p["read_min"] < 60
