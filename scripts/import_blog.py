"""Импорт блога FinServ из присланного владельцем HTML в public/data/blog.json и web/img/blog/.

    python -m scripts.import_blog <путь к html> [--data public/data/blog.json] [--img web/img/blog]

Исходный HTML в репозиторий не кладём. Разбираем каталог (`article.card`) и тексты (`article.article`),
текст проходит через allowlist-санитайзер (теги, class, href), два спрайт-листа webp достаём из CSS без
перекодирования, кадры обложек режем по координатам спрайта в отдельные webp. Вывод детерминированный:
повторный запуск на том же файле даёт те же байты. Формат — web/CONTRACT.md, раздел «Блог».
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import html
import io
import json
import math
import os
import re
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_FILE = ROOT / "public" / "data" / "blog.json"
IMG_DIR = ROOT / "web" / "img" / "blog"
EXPECTED_POSTS = 13
SOURCE = "FinServ"
WORDS_PER_MIN = 200
CROP_ASPECT = 1.7              # пропорции карточки каталога в оригинале (.art { aspect-ratio: 1.7 })
CROP_MAX_BYTES = 60_000
SHEET_COLS = {"cover": 3, "literacy": 2}     # background-size: 300% / 200% auto → число колонок спрайта

ALLOWED_TAGS = {"p", "section", "h2", "h3", "h4", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "caption", "a",
                "strong", "em", "b", "i", "sup", "sub", "br", "blockquote", "figure", "figcaption", "span", "div"}
ALLOWED_CLASSES = {"note", "num", "muted", "table-wrap", "comparison", "trend", "bars", "clinic-plates",
                   "reading-path", "reading-ledger", "reading-choices", "reading-timeline"}
DROP_CONTENT = {"script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math", "head"}
VOID = {"br", "hr", "img", "meta", "link", "input", "source", "wbr"}
HREF_OK = re.compile(r"(https?://[^\s<>\"']+|#[\w\-]*)")
DANGER = re.compile(r"<script|<style|<iframe|\son\w+\s*=|javascript:|data:|vbscript:", re.I)


# ---------------------------------------------------------------- мини-DOM
class Node:
    def __init__(self, tag, attrs=None, parent=None):
        self.tag, self.attrs, self.parent, self.kids = tag, dict(attrs or {}), parent, []

    @property
    def classes(self):
        return set(self.attrs.get("class", "").split())

    def walk(self):
        for k in self.kids:
            if isinstance(k, Node):
                yield k
                yield from k.walk()

    def find_all(self, tag=None, cls=None):
        return [n for n in self.walk() if (tag is None or n.tag == tag) and (cls is None or cls in n.classes)]

    def find(self, tag=None, cls=None):
        r = self.find_all(tag, cls)
        return r[0] if r else None

    def text(self):
        return "".join(k if isinstance(k, str) else k.text() for k in self.kids)


class _Builder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = self.cur = Node("#root")

    def handle_starttag(self, tag, attrs):
        n = Node(tag, [(k, v or "") for k, v in attrs], self.cur)
        self.cur.kids.append(n)
        if tag not in VOID:
            self.cur = n

    def handle_startendtag(self, tag, attrs):
        self.cur.kids.append(Node(tag, [(k, v or "") for k, v in attrs], self.cur))

    def handle_endtag(self, tag):
        n = self.cur
        while n is not self.root and n.tag != tag:
            n = n.parent
        if n is not self.root:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.kids.append(data)


def parse_dom(src: str) -> Node:
    b = _Builder()
    b.feed(src)
    b.close()
    return b.root


# ---------------------------------------------------------------- санитайзер
def _href(v: str):
    v = v.strip()
    return v if HREF_OK.fullmatch(v) else None


def sanitize(node: Node) -> str:
    """Дочерние узлы node → безопасный html (allowlist тегов, class, href; без стилей и обработчиков)."""
    out = []
    for k in node.kids:
        if isinstance(k, str):
            if k.strip() or "\n" not in k:       # отступы между блоками исходника выбрасываем
                out.append(html.escape(k, quote=False))
            continue
        t = k.tag
        if t in DROP_CONTENT:
            continue
        inner = sanitize(k)
        if t not in ALLOWED_TAGS:
            out.append(inner)                     # неизвестный тег — только его текст
            continue
        attrs = []
        cls = " ".join(sorted(k.classes & ALLOWED_CLASSES))
        if cls:
            attrs.append(("class", cls))
        if t == "a":
            href = _href(k.attrs.get("href", ""))
            if href is None:
                out.append(inner)                 # ссылка без допустимого href — просто текст
                continue
            attrs.append(("href", href))
            if href.startswith("http"):
                attrs += [("rel", "noopener noreferrer"), ("target", "_blank")]
        if t in ("td", "th"):
            for a in ("colspan", "rowspan"):
                if re.fullmatch(r"[1-9]\d?", k.attrs.get(a, "")):
                    attrs.append((a, k.attrs[a]))
        a_s = "".join(f' {n}="{html.escape(v, quote=True)}"' for n, v in attrs)
        out.append(f"<{t}{a_s}>" if t in VOID else f"<{t}{a_s}>{inner}</{t}>")
    return "".join(out)


def _clean(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


# ---------------------------------------------------------------- разбор источника
def extract_sheets(src: str) -> dict[str, bytes]:
    out = {}
    for name in SHEET_COLS:
        m = re.search(rf'--{name}-sheet:\s*url\(["\']?data:image/webp;base64,([A-Za-z0-9+/=]+)', src)
        if not m:
            raise ValueError(f"нет спрайта --{name}-sheet (data:image/webp)")
        data = base64.b64decode(m.group(1))
        if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            raise ValueError(f"--{name}-sheet: не webp")
        out[name] = data
    return out


def cover_positions(src: str) -> dict[str, tuple[str, str]]:
    """{класс: (x, y)} из CSS вида `.fx { --x: 0%; --y: 12%; }`."""
    pos = {m[0]: (m[1], m[2]) for m in re.findall(r"\.(\w+)\s*\{\s*--x:\s*([\d.]+%);\s*--y:\s*([\d.]+%);\s*\}", src)}
    if not pos:
        raise ValueError("в CSS нет координат обложек (--x/--y)")
    return pos


def parse_blog(src: str) -> dict:
    dom = parse_dom(src)
    pos = cover_positions(src)
    topics = [{"id": b.attrs["data-filter"], "label": _clean(b.text())}
              for b in dom.find_all("button") if b.attrs.get("data-filter") not in (None, "all")]
    pages = {a.attrs["id"]: a for a in dom.find_all("article", "article")}
    posts = []
    for card in dom.find_all("article", "card"):
        link = card.find("a", "card-link")
        slug = link.attrs["href"].lstrip("#")
        page = pages.get(slug)
        if page is None:
            raise ValueError(f"{slug}: нет страницы статьи")
        meta = [_clean(s.text()) for s in card.find("div", "meta").find_all("span")]
        art = card.find("span", "art").classes - {"art"}
        sheet = "literacy" if "literacy-cover" in art else "cover"
        key = (art - {"literacy-cover"}).pop()
        if key not in pos:
            raise ValueError(f"{slug}: нет координат обложки {key!r}")
        copy = page.find("div", "copy")
        srcs = []
        for li in (page.find("section", "sources").find_all("li") if page.find("section", "sources") else []):
            a = li.find("a")
            srcs.append({"title": _clean(li.text()), "url": a.attrs.get("href", "").strip() if a else None})
        lead = _clean(page.find("p", "deck").text()) if page.find("p", "deck") else ""
        figures = [{"label": _clean(d.find("dt").text()), "value": _clean(d.find("dd").text())}
                   for d in (page.find("dl", "figures").find_all("div") if page.find("dl", "figures") else [])]
        body = sanitize(copy) if copy else ""
        words = len(re.sub(r"<[^>]+>", " ", html.unescape(f"{lead} {body}")).split())
        title = _clean(card.find("h2").text())
        if _clean(page.find("h1").text()) != title:
            raise ValueError(f"{slug}: заголовок карточки и статьи различаются")
        posts.append({
            "slug": slug, "title": title, "topic": card.attrs.get("data-topic", ""), "topic_label": meta[0],
            "description": _clean(card.find("p", "card-description").text()),
            "date_label": meta[1] if len(meta) > 1 else "",
            "featured": "featured" in card.classes,
            "cover": {"file": f"img/blog/{slug}.webp", "sheet": sheet, "x": pos[key][0], "y": pos[key][1]},
            "lead": lead, "figures": figures, "body_html": body, "sources": srcs,
            "read_min": max(1, math.ceil(words / WORDS_PER_MIN)),
        })
    return {"source": SOURCE, "topics": topics, "posts": posts}


# ---------------------------------------------------------------- обложки
def crop_cover(sheet_bytes: bytes, sheet: str, x: str, y: str) -> bytes:
    """Кадр спрайта: ровно то, что показывал CSS (`background-position: x y`, ширина кадра = W / колонок,
    высота = ширина / 1.7). Смещение в px источника: left = (W - cw)·x, top = (H - ch)·y."""
    from PIL import Image
    im = Image.open(io.BytesIO(sheet_bytes)).convert("RGB")
    cw = im.width / SHEET_COLS[sheet]
    ch = cw / CROP_ASPECT
    left = round((im.width - cw) * float(x.rstrip("%")) / 100)
    top = round((im.height - ch) * float(y.rstrip("%")) / 100)
    frame = im.crop((left, top, left + round(cw), top + round(ch)))
    for q in (82, 76, 70, 64, 58):
        buf = io.BytesIO()
        frame.save(buf, "WEBP", quality=q, method=6)
        if buf.tell() <= CROP_MAX_BYTES:
            return buf.getvalue()
    raise ValueError(f"обложка {sheet} {x} {y}: больше {CROP_MAX_BYTES} Б даже при q=58")


# ---------------------------------------------------------------- проверка
def validate(doc: dict, expected: int | None = -1) -> None:
    expected = EXPECTED_POSTS if expected == -1 else expected
    posts = doc["posts"]
    if expected is not None and len(posts) != expected:
        raise ValueError(f"постов {len(posts)}, ожидалось {expected}")
    if not posts:
        raise ValueError("нет постов")
    slugs = [p["slug"] for p in posts]
    if len(set(slugs)) != len(slugs):
        raise ValueError("slug не уникальны")
    tids = {t["id"] for t in doc["topics"]}
    for p in posts:
        s = p["slug"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9\-]*", s):
            raise ValueError(f"{s}: недопустимый slug")
        for f in ("title", "description", "lead", "body_html", "topic_label"):
            if not p[f].strip():
                raise ValueError(f"{s}: пустое поле {f}")
        if p["topic"] not in tids:
            raise ValueError(f"{s}: тема {p['topic']!r} нет в topics")
        if DANGER.search(p["body_html"]):
            raise ValueError(f"{s}: в body_html опасная разметка")
        for h in re.findall(r'href="([^"]*)"', p["body_html"]):
            if not (h.startswith("https://") or h.startswith("#")):
                raise ValueError(f"{s}: ссылка в тексте не https: {h!r}")
        for src in p["sources"]:
            if not src["title"] or (src["url"] is not None and not src["url"].startswith("https://")):
                raise ValueError(f"{s}: источник без названия или не https: {src!r}")
    if sum(p["featured"] for p in posts) != 1:
        raise ValueError("featured должен быть ровно у одного поста")


# ---------------------------------------------------------------- запись
def _atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".blog-tmp-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def build(src: str) -> tuple[dict, dict[str, bytes]]:
    """(документ без updated, {имя файла в img/blog: байты}); ничего не пишет."""
    doc = parse_blog(src)
    validate(doc)
    sheets = extract_sheets(src)
    files = {"cover-sheet.webp": sheets["cover"], "literacy-sheet.webp": sheets["literacy"]}
    for p in doc["posts"]:
        c = p["cover"]
        files[f"{p['slug']}.webp"] = crop_cover(sheets[c["sheet"]], c["sheet"], c["x"], c["y"])
    return doc, files


def write(src: str, data_file: Path = DATA_FILE, img_dir: Path = IMG_DIR) -> dict:
    doc, files = build(src)
    prev = json.loads(data_file.read_text(encoding="utf-8")) if data_file.is_file() else {}
    same = all(prev.get(k) == doc[k] for k in doc)
    doc = {"updated": prev["updated"] if same and prev.get("updated") else dt.date.today().isoformat(), **doc}
    for name, data in files.items():
        _atomic(img_dir / name, data)
    _atomic(data_file, (json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
    return doc


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("html", type=Path)
    ap.add_argument("--data", type=Path, default=DATA_FILE)
    ap.add_argument("--img", type=Path, default=IMG_DIR)
    a = ap.parse_args(argv)
    doc = write(a.html.read_text(encoding="utf-8"), a.data, a.img)
    print(f"{len(doc['posts'])} постов, обновлено {doc['updated']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
