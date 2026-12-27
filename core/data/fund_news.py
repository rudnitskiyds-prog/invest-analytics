"""
Новости фондов для скринера: Telegram-канал Investfunds (публичная веб-лента t.me/s/investfundsru).

Текст не переписывается и моделью не обрабатывается: убираются эмодзи (маркеры списков остаются),
строки из одних хэштегов и реклама Cbonds, добавляется ключ логотипа. Разбор — чистые функции, загрузка — fetch().
"""
from __future__ import annotations

import re
import time
from urllib.parse import urlsplit

from core.data import news

CHANNEL = "investfundsru"
URL = f"https://t.me/s/{CHANNEL}"
KEEP = 40   # ≈ две недели канала; каждый запуск читает их заново, история не копится

# эмодзи из news плюс фигуры-маркеры списков, которых там нет
_JUNK = re.compile(news._EMOJI.pattern[:-1] + "■-◿]")
# цветные маркеры списков канала: в начале строки текста остаются, остальные эмодзи убираются
_MARK = re.compile("^\\s*([🔵🔴🟠🟡🟢🟣🟤⚫⚪🟥🟧🟨🟩🟦🟪🟫⬛⬜◾◽▪▫⏺🔹🔸🔷🔶🔺🔻✅✔☑🔘🛑⭕✳]\ufe0f?)")
_PODCAST = re.compile(r"^.*подкаст\w*.*cbonds.*$", re.I | re.M)   # хвост-реклама внутри обычной новости

# УК: как пишет канал -> имя из uk_logos.json / img/uk/manifest.json
_UK = [(re.compile(rx), name) for rx, name in (
    (r"Альфа[- ]Капитал", "Альфа Капитал"), (r"\bВИМ\b", "ВИМ Инвестиции"), (r"Т-Капитал", "Т-Капитал"),
    (r"(?:УК|от)\s+[«\"]Первая|Первая\s*[-–]\s*Фонд|[«\"]Первая[»\"]", "Первая"), (r"ДОХОДЪ|ДоходЪ", "ДоходЪ"),
    (r"\bАТОН\b|Атон\b", "АТОН"), (r"\bБКС\b", "БКС"), (r"\bААА\b", "ААА"), (r"\bСОЛИД\b|[«\"]Солид", "Солид"),
    (r"\bСФН\b|Современные [Фф]онды [Нн]едвижимости", "СФН"), (r"[«\"]Озона?[»\"]|\bOzon\b", "Озон"),
    (r"\bПСБ\b|Промсвяз", "Промсвязь"), (r"\bРСХБ\b", "РСХБ"), (r"Ингосстрах", "Ингосстрах"),
    (r"[«\"]Доверительн", "Доверительная"), (r"Финам", "Финам"), (r"Контрада", "Контрада"),
    (r"Активо\b", "АКТИВО-КАПИТАЛ"), (r"Арсагера", "Арсагера"), (r"Арикапитал", "Арикапитал"), (r"ТРИНФИКО", "ТРИНФИКО"),
    (r"(?:УК|от)\s+[«\"]Открытие", "Открытие"), (r"МКБ Инвестиции", "МКБ"), (r"\bБСПБ\b", "БСПБ"),
    (r"Райффайзен", "Райффайзен"), (r"\bАК БАРС\b|Ак Барс", "АК БАРС"), (r"\bАгана\b|АГАНА", "АГАНА"),
)]
_OTHER_UK = re.compile(r"\bУК\s+[«\"]([^»\"\n]{2,40})[»\"]")   # остальные УК — монограмма по названию

_TOPICS = [(key, re.compile(rx, re.I)) for key, rx in (
    ("crypto", r"биткоин|биткойн|крипт|bitcoin|эфириум"),
    ("moex", r"мосбирж|мосбиржа|московск\w+ бирж"),
    ("cbr", r"банк\w* россии|\bЦБ\b|ключев\w+ ставк"),
    ("gov", r"госдум|минфин|\bФНС\b|налог|законопроект|совфед|правительств"),
)]


def is_ad(text: str, links: list[str]) -> bool:
    first = next((line for line in text.split("\n") if line.strip()), "")
    return bool(re.search(r"#\w*cbonds\w*|\berid\b|#реклама", text, re.I) or "cbonds" in first.lower()
                or any((urlsplit(u).hostname or "").endswith("cbonds-congress.ru") for u in links))


def clean(text: str) -> str:
    """Без эмодзи (кроме маркеров списков), рекламного хвоста и строк из одних хэштегов; пустая строка — граница абзацев."""
    out, gap = [], False
    for line in _PODCAST.sub("", text).split("\n"):
        mark = _MARK.match(line)
        body = " ".join(_JUNK.sub("", line[mark.end():] if mark else line).split())
        if not re.search(r"\w", re.sub(r"#\w+", "", body)):
            gap = gap or not line.strip()
            continue
        if gap and out:
            out.append("")
        gap = False
        out.append((f"{mark[1]}\u2002" if mark else "") + body.replace("#", ""))
    return "\n".join(out)


def _uks(text: str) -> list[str]:
    """УК, названные в тексте, в порядке появления."""
    found = [(m.start(), name) for rx, name in _UK if (m := rx.search(text))]
    if not found:
        found = [(m.start(), m[1]) for m in _OTHER_UK.finditer(text)]
    return list(dict.fromkeys(name for _, name in sorted(found)))


def logo(title: str, text: str) -> str:
    """Ключ значка: «uk:<УК>» | crypto | moex | cbr | gov | fund. Заголовок важнее текста."""
    if uks := _uks(title):
        return f"uk:{uks[0]}"
    for key, rx in _TOPICS:
        if rx.search(title):
            return key
    uks = _uks(text.split("\n")[0])   # только первый абзац: дальше УК упоминают попутно
    return f"uk:{uks[0]}" if len(uks) == 1 else "fund"   # несколько УК или ни одной — общий значок


def item(post: dict) -> dict | None:
    """Пост -> запись fund_news.json или None (реклама, пост без текста)."""
    if is_ad(post["text"], post["links"]):
        return None
    lines = clean(post["text"]).split("\n")
    title, text = " ".join(_JUNK.sub("", lines[0]).split()), "\n".join(lines[1:]).strip()
    if not title:
        return None
    title = title[0].upper() + title[1:]
    return {"id": f"if-{post['id']}", "time": post["time"].isoformat(timespec="seconds"), "title": title,
            "text": text, "url": f"https://t.me/{CHANNEL}/{post['id']}",
            # рэнкинги — собственный материал Investfunds: их значок, даже если в тексте названа УК или биржа
            "logo": "fund" if re.search(r"#рэнкинг", post["text"], re.I) else logo(title, text)}


def fetch(keep: int = KEEP, max_pages: int = 5, pause: float = 1.0) -> list[dict]:
    """Последние keep новостей, новые первыми. Сбой первой страницы — исключение, следующих — что есть."""
    items: dict[int, dict] = {}
    before = None
    for page in range(max_pages):
        try:
            batch = news.parse_telegram(news._get(URL, {"before": before} if before else None), CHANNEL)
        except Exception:
            if page == 0:
                raise
            break
        if page == 0 and not any(p["text"] for p in batch):   # блокировка или смена вёрстки — сбой
            raise ValueError("в ленте t.me нет сообщений с текстом")
        if not batch:
            break
        items.update({p["id"]: it for p in batch if (it := item(p))})
        before = min(p["id"] for p in batch)
        if len(items) >= keep:
            break
        time.sleep(pause)
    return [items[k] for k in sorted(items, reverse=True)][:keep]
