"""
Логотипы банков витрины вкладов: сборщик скачивает их один раз с CDN агрегаторов (Сравни, Банки.ру,
Финуслуги — те же картинки, что на их страницах) и кладёт в репозиторий, web/img/banks/<slug>.<svg|png|jpg|webp>.
Браузер посетителя грузит логотип с нашего хоста; к CDN агрегаторов он не обращается.

Правила: только https-источник; Content-Type и сигнатура файла — svg / png / jpeg / webp; размер ≤ MAX_BYTES;
SVG санитизируется по белому списку элементов и атрибутов (sanitize_svg; с ENTITY или нестандартным DOCTYPE —
отбрасывается). Справочник public/data/bank_logos.json хранит исходный URL и дату
загрузки: файл перекачивается раз в REFRESH_DAYS дней или при смене исходного URL. Сбой загрузки — у банка
остаётся прежний файл (если был), иначе логотипа нет; шаг сборщика не падает. Бюджет времени — на вызов:
что не успели, докачается на следующий день.

Путь в данных (deposits.json, banks[].logo) — относительно web/ (как img/uk/… у логотипов УК): страница
web/index.html подставляет его в <img src> как есть.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Callable, Optional

import requests

FILES_DIR = "img/banks"                 # относительно web/
MAX_BYTES = 100 * 1024
REFRESH_DAYS = 30
PAUSE = 0.4                             # между загрузками, с
TIMEOUT = 15
USER_AGENT = "Mozilla/5.0 (compatible; InvestAnalytics data collector; student project)"
TYPES = {"image/svg+xml": "svg", "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp"}
SLUG_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
LOCAL_RE = re.compile(r"^img/banks/[a-z0-9-]+\.(?:svg|png|jpg|webp)$")

_sleep: Callable[[float], None] = time.sleep     # подменяются в тестах
_clock: Callable[[], float] = time.monotonic

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
ET.register_namespace("", SVG_NS)
ET.register_namespace("xlink", XLINK_NS)
XML_NS = "http://www.w3.org/XML/1998/namespace"
# белый список элементов SVG (локальные имена); всё прочее — удаляется вместе с потомками
_ALLOWED_TAGS = {
    "svg", "g", "defs", "symbol", "use", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
    "text", "tspan", "textpath", "title", "desc", "metadata", "style", "lineargradient", "radialgradient", "stop",
    "clippath", "mask", "pattern", "filter", "image",
    "feblend", "fecolormatrix", "fecomponenttransfer", "fecomposite", "feconvolvematrix", "fediffuselighting",
    "fedisplacementmap", "fedistantlight", "fedropshadow", "feflood", "fefunca", "fefuncb", "fefuncg", "fefuncr",
    "fegaussianblur", "femerge", "femergenode", "femorphology", "feoffset", "fepointlight",
    "fespecularlighting", "fespotlight", "fetile", "feturbulence",            # feImage — нет (внешние ресурсы)
}
_ATTR_NS = {"", XLINK_NS, XML_NS}
_SAFE_DATA = re.compile(r"^data:image/(?:png|jpeg|jpg|webp);base64,[a-z0-9+/=\s]*$", re.I)
_URL = re.compile(r"url\(\s*(['\"]?)\s*([^)'\"]*)", re.I)
_CSS_BAD = re.compile(r"\\|image-set|@import|expression|behavior|javascript:", re.I)


def _split(tag: str) -> tuple[str, str]:
    """«{ns}local» -> (ns, local в нижнем регистре); без пространства имён — ("", local)."""
    if not isinstance(tag, str):
        return "?", ""
    if tag.startswith("{"):
        ns, _, local = tag[1:].partition("}")
        return ns, local.lower()
    return "", tag.lower()


def _local(tag: str) -> str:
    return _split(tag)[1]


def css_safe(text: Any) -> bool:
    """CSS (атрибут style или <style>) без экранирования «\\», image-set, @import, expression, javascript:
    и с url(…) только на #id внутри документа."""
    t = str(text or "")
    if _CSS_BAD.search(t):
        return False
    return all(m.group(2).strip().startswith("#") for m in _URL.finditer(t))


def _href_ok(val: str, tag: str) -> bool:
    v = val.strip()
    return v.startswith("#") or (tag == "image" and bool(_SAFE_DATA.match(v)))


def sanitize_svg(data: bytes) -> Optional[bytes]:
    """SVG -> безопасный SVG (bytes, UTF-8) или None, если это не SVG, его нельзя разобрать или результат > MAX_BYTES.

    Белый список: корень — <svg> в пространстве имён SVG; элементы вне пространства SVG и не из _ALLOWED_TAGS
    (script, foreignObject, feImage, анимации set/animate…, a, iframe и т. п.) удаляются вместе с потомками.
    Атрибуты — только без пространства имён или из xlink / xml; on* — удаляются; href / xlink:href — только
    «#id» (у <image> — ещё data:image/png|jpeg|webp;base64). Атрибут style и <style> (текст целиком, включая
    текст после вложенных элементов) с «\\», image-set, @import, expression или url(…) не на #id — удаляются.
    Стандартный DOCTYPE SVG 1.0/1.1 (PUBLIC без внутреннего подмножества) вырезается; иной DOCTYPE или
    ENTITY — отказ (защита от XXE и «бомб»)."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None
    text = re.sub(r'<!DOCTYPE\s+svg\s+PUBLIC\s+"[^"<>\[]*"\s+"[^"<>\[]*"\s*>', "", text, count=1, flags=re.I)
    if re.search(r"<!DOCTYPE|<!ENTITY", text, re.I):
        return None
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None
    if _split(root.tag) != (SVG_NS, "svg"):
        return None

    def clean(el: ET.Element) -> None:
        tag = _local(el.tag)
        for attr in list(el.attrib):
            ns, a = _split(attr)
            val = el.attrib[attr]
            if ns not in _ATTR_NS or a.startswith("on") or (a == "href" and not _href_ok(val, tag)) \
                    or (a == "style" and not css_safe(val)) or ("url(" in val.lower() and not css_safe(val)):
                del el.attrib[attr]
        for child in list(el):
            ns, name = _split(child.tag)
            if ns != SVG_NS or name not in _ALLOWED_TAGS:
                el.remove(child)             # вместе с потомками и хвостовым текстом
                continue
            if name == "style":
                css = "".join(child.itertext())
                if not css_safe(css):
                    el.remove(child)
                    continue
                for sub in list(child):      # в <style> — только текст
                    child.remove(sub)
                child.text = css
                continue
            if name == "image" and not any(_local(k) == "href" and _href_ok(v, "image") for k, v in child.attrib.items()):
                el.remove(child)
                continue
            clean(child)

    clean(root)
    out = ET.tostring(root, encoding="utf-8", xml_declaration=False)
    return out if len(out) <= MAX_BYTES else None


def detect_ext(content_type: Any, data: bytes) -> Optional[str]:
    """Расширение файла по Content-Type, подтверждённое сигнатурой; несовпадение / иной тип -> None."""
    ct = str(content_type or "").split(";")[0].strip().lower()
    ext = TYPES.get(ct)
    if ext == "png" and data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if ext == "jpg" and data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if ext == "webp" and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if ext == "svg" and b"<svg" in data[:4096].lower():
        return "svg"
    return None


def fetch_logo(session: Any, url: str, timeout: float = TIMEOUT) -> tuple[str, bytes]:
    """Скачать логотип -> (расширение, содержимое, уже санитизированное для SVG). Ошибка — ValueError."""
    if not isinstance(url, str) or not url.startswith("https://"):
        raise ValueError("не https")
    r = session.get(url, headers={"User-Agent": USER_AGENT, "Accept": "image/svg+xml,image/png,image/webp,image/jpeg"},
                    timeout=timeout, stream=True)
    try:
        code = int(getattr(r, "status_code", 0) or 0)
        if code != 200:
            raise ValueError(f"HTTP {code}")
        chunks, size = [], 0
        for chunk in r.iter_content(16384):
            size += len(chunk)
            if size > MAX_BYTES:
                raise ValueError(f"больше {MAX_BYTES // 1024} КБ")
            chunks.append(chunk)
        data = b"".join(chunks)
        ctype = r.headers.get("Content-Type")
    finally:
        close = getattr(r, "close", None)
        if callable(close):
            close()
    ext = detect_ext(ctype, data)
    if ext is None:
        raise ValueError(f"тип {ctype!r} не картинка svg/png/jpeg/webp")
    if ext == "svg":
        data = sanitize_svg(data)
        if data is None:
            raise ValueError("SVG не прошёл санитизацию")
    return ext, data


def _fresh(entry: dict, src: str, now: dt.datetime, web_dir: Path) -> bool:
    f = entry.get("file")
    if not (isinstance(f, str) and LOCAL_RE.match(f) and (web_dir / f).is_file()) or entry.get("src") != src:
        return False
    try:
        t = dt.datetime.fromisoformat(str(entry.get("fetched")))
    except ValueError:
        return False
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return now - t < dt.timedelta(days=REFRESH_DAYS)


def update_logos(wanted: dict[str, Optional[str]], web_dir: Path, index_path: Path, *, session: Any = None,
                 budget_s: float = 150.0, now: Optional[dt.datetime] = None) -> tuple[dict[str, Optional[str]], dict]:
    """Скачать недостающие / устаревшие логотипы.

    wanted — {slug банка: исходный URL (CDN агрегатора) или уже локальный путь img/banks/… или None}.
    Возвращает ({slug: путь относительно web/ или None}, статистика {downloaded, cached, failed, skipped_budget}).
    Справочник index_path — {slug: {src, file, fetched}}; сохраняется атомарно после работы."""
    now = now or dt.datetime.now(dt.timezone.utc)
    try:
        index = json.loads(index_path.read_text(encoding="utf-8"))
        index = index.get("items", index) if isinstance(index, dict) else {}
    except (OSError, ValueError):
        index = {}
    s = session if session is not None else requests.Session()
    out: dict[str, Optional[str]] = {}
    stats = {"downloaded": 0, "cached": 0, "failed": 0, "skipped_budget": 0}
    deadline = _clock() + budget_s
    first = True                 # до первой удачной загрузки пауза не нужна
    files_root = (web_dir / FILES_DIR).resolve()
    for slug_, src in sorted(wanted.items()):
        if not isinstance(slug_, str) or not SLUG_RE.fullmatch(slug_):
            out[slug_] = None                                     # имя файла — только [a-z0-9-]+
            continue
        entry = index.get(slug_) if isinstance(index.get(slug_), dict) else {}
        have = entry.get("file") if isinstance(entry.get("file"), str) and LOCAL_RE.match(entry["file"]) \
            and (web_dir / entry["file"]).is_file() else None
        if isinstance(src, str) and LOCAL_RE.match(src):          # строка из прошлого файла — уже локальный путь
            out[slug_] = src if (web_dir / src).is_file() else have
            continue
        if not isinstance(src, str) or not src.startswith("https://"):
            out[slug_] = have
            continue
        if _fresh(entry, src, now, web_dir):
            out[slug_] = have
            stats["cached"] += 1
            continue
        if _clock() >= deadline:
            out[slug_] = have
            stats["skipped_budget"] += 1
            continue
        if not first:
            _sleep(PAUSE)            # пауза только после удачной загрузки (сбои обычно мгновенные)
        try:
            ext, data = fetch_logo(s, src, timeout=min(TIMEOUT, max(1.0, deadline - _clock())))
        except Exception as e:  # noqa: BLE001 — сбой логотипа не ломает шаг
            out[slug_] = have
            stats["failed"] += 1
            if stats["failed"] <= 10:
                print(f"  логотип {slug_}: {type(e).__name__}: {str(e)[:120]}")
            continue
        rel = f"{FILES_DIR}/{slug_}.{ext}"
        path = web_dir / rel
        if path.resolve().parent != files_root:                   # путь строго внутри web/img/banks
            out[slug_] = have
            stats["failed"] += 1
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
        if have and have != rel:                                  # сменился формат — старый файл не нужен
            (web_dir / have).unlink(missing_ok=True)
        index[slug_] = {"src": src, "file": rel, "fetched": now.isoformat(timespec="seconds")}
        first = False
        out[slug_] = rel
        stats["downloaded"] += 1
    tmp = index_path.with_name(f".{index_path.name}.tmp")
    tmp.write_text(json.dumps({"items": dict(sorted(index.items()))}, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(index_path)
    return out, stats
