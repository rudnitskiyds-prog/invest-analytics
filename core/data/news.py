"""
Новости для платформы: Telegram-канал MarketTwits (публичная веб-лента t.me/s/markettwits)
и RSS Банка России. Разбор и фильтр — чистые функции, загрузка — fetch_markettwits() / fetch_cbr().

Лента t.me/s — HTML (официальной выгрузки без токена у Telegram нет). Текст канала не переписывается:
хранится текст поста целиком без эмодзи и хэштегов и ссылка на сам пост. Содержимое недоверенное —
наружу отдаётся только текст и ссылки http(s). Кэш не используется: новости нужны свежими.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import re
import time
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from urllib.parse import urlsplit

import requests

CHANNEL = "markettwits"
TG_URL = f"https://t.me/s/{CHANNEL}"
CBR_RSS = "https://www.cbr.ru/rss/RssNews"
KEEP_DAYS = 14             # общие новости
KEEP_DAYS_TICKERS = 90     # новости о бумагах: метки на графике за месяцы
MAX_ITEMS = 3000           # ≈1,5 МБ: файл читает браузер, ответ шлюза ограничен 3,5 МБ


def _rx(pattern: str) -> re.Pattern:
    return re.compile(pattern, re.I)


# --- тексты ---------------------------------------------------------------

# эмодзи, флаги, стрелки и служебные символы, склеивающие эмодзи
_EMOJI = re.compile("[\U0001F000-\U0001FAFF\U000E0000-\U000E007F←-⇿⌀-⏿"
                    "☀-➿⬀-⯿​-‏⃣️]")
_HASHTAG = re.compile(r"#(\w+)")


# сокращения, которые остаются заглавными в строке, набранной капсом
_UPPER = set("РФ ЦБ США ЕС ОАЭ КНР ОФЗ ВВП ФРС ЕЦБ ОПЕК МВФ ФНС ФНБ ФАС МСФО РСБУ СД ГОСА ВОСА НДФЛ НДС ИИС СПГ НПЗ ПАО АО ООО "
             "МСК СМИ ТАСС РИА МИД МВД ФСБ СВО РЖД ОАО ЧП МРОТ ЖКХ ГК ММК НЛМК ТМК МТС АФК ВТБ ПСБ ЦФА БПИФ ПИФ НПФ ИИ ИТ ВСУ НАТО ООН СНГ БРИКС".split())
# имена собственные: основа -> написание с заглавной
_PROPER = re.compile(r"\b(росси(?!йск|ян)|госдум|дум[аыуе]\b|минфин|минэнерго|минэк|минцифр|мосбирж|банк[ае]? росси|правительство рф|"
                     r"кремл|москв|петербург|кита(?:й|я|ю|е|ем)\b|европ[аыеу]\b|евросоюз|украин(?!ск|ц)|иран(?!ск|ц)|инди[ияю]\b|трамп|путин|набиуллин|"
                     r"силуанов|мишустин|песков|новак|решетников|чемезов|сбер(?!ег|еж)|газпром|лукойл|роснефт|новатэк|норникел|яндекс|"
                     r"ozon|аэрофлот|татнефт|полюс|алрос|северстал)", re.I)
# подпись и упоминание без инициалов: фамилия -> (инициалы, имя)
_PEOPLE = {"Путин": ("В.В.", "Владимир"), "Мишустин": ("М.В.", "Михаил"), "Набиуллин": ("Э.С.", "Эльвира"),
           "Силуанов": ("А.Г.", "Антон"), "Решетников": ("М.Г.", "Максим"), "Новак": ("А.В.", "Александр"),
           "Песков": ("Д.С.", "Дмитрий"), "Заботкин": ("А.Б.", "Алексей"), "Орешкин": ("М.С.", "Максим"),
           "Мантуров": ("Д.В.", "Денис"), "Лавров": ("С.В.", "Сергей"), "Греф": ("Г.О.", "Герман"),
           "Аксаков": ("А.Г.", "Анатолий"), "Моисеев": ("А.В.", "Алексей")}
_PERSON = re.compile(r"(?<![\w.])(" + "|".join(_PEOPLE) + r")(а|у|ым|ой|е)?(?!\w)")
# перед фамилией — должность; другое слово с заглавной считаем именем («Анна Новак»), инициалы не ставим
_TITLES = {"Президент", "Глава", "Премьер", "Премьер-министр", "Министр", "Вице-премьер", "Помощник", "Зампред"}
# имя (и отчество после него) в строке из капса
_NAMES = re.compile(r"\b((?:владимир|михаил|антон|максим|александр|дмитри|алекс[ей]|денис|серге|герман|анатоли|дональд|эльвир)"
                    r"(?:а|у|ом|ем|ой|й|я|ю|е|ы|и)?)\b(\s+\w+(?:ович|евич|ьевич|овна|евна)(?:а|у|ем|ы|е)?\b)?")


def _unshout(line: str) -> str:
    """Строка, набранная капсом, — обычным регистром; остальные не меняются."""
    letters = [c for c in line if c.isalpha()]
    if len(letters) < 4 or sum(c.islower() for c in letters) > 0.2 * len(letters):
        return line
    # латиница (тикеры, бренды) и сокращения из списка остаются как есть
    out = re.sub(r"[А-ЯЁ]+", lambda m: m[0] if m[0] in _UPPER else m[0].lower(), line)
    out = _NAMES.sub(lambda m: m[1].capitalize() + (" " + m[2].strip().capitalize() if m[2] else ""), out)
    out = _PROPER.sub(lambda m: m[0].capitalize(), out)
    out = out.replace("Банк россии", "Банк России").replace("банк России", "Банк России")
    # заглавная в начале фразы и подписи «— Фамилия»; строка с цифры («10 руб/акц») начинается не словом
    return re.sub(r"(^[^\w]*|[.!?]\s+|[—–]\s*(?=\w+$))([а-яё])", lambda m: m[1] + m[2].upper(), out)


def _initials(line: str) -> str:
    """«Путин» → «В.В. Путин», только где фамилия стоит одна: без инициалов, имени и отчества рядом."""
    def add(m):
        before, after = line[:m.start()].rstrip(), line[m.end():]
        prev = re.search(r"[\w-]+$", before)
        named = (re.search(r"[А-ЯЁ]\.$", before)
                 or (prev and prev[0][0].isupper() and not prev[0].isupper() and prev[0] not in _TITLES)
                 or re.match(r"\s+(?:[А-ЯЁ]\.|[А-ЯЁ][а-яё]+)", after))
        return m[0] if named else f"{_PEOPLE[m[1]][0]} {m[0]}"
    return _PERSON.sub(add, line)


def clean_title(text: str) -> str:
    """Пост целиком, абзацы разделены переводом строки: строки только из хэштегов и эмодзи выброшены, у хэштега внутри фразы убрана «#»."""
    lines = []
    for line in _EMOJI.sub("", text).split("\n"):
        if not re.search(r"\w", _HASHTAG.sub("", line)):
            continue
        # два и больше хэштегов перед словами — рубрики; один — обычно предмет фразы («#SBER отчитался»)
        line = re.sub(r"^\s*(?:#\w+\s+){2,}(?=[^\W\d_]{2,}|[«\"])", "", line)
        lines.append(_initials(_unshout(" ".join(_HASHTAG.sub(r"\1", line).split()))))
    # новость начинается с заглавной («акционеры…»); латиницу не трогаем (iPhone)
    return re.sub(r"^([^\w]*)([а-яё])", lambda m: m[1] + m[2].upper(), "\n".join(lines))


def _http_url(url) -> str | None:
    if not isinstance(url, str) or re.search(r"[\s<>\"']", url):
        return None
    try:
        p = urlsplit(url)
    except ValueError:
        return None
    return url if p.scheme in ("http", "https") and p.netloc else None


# --- бумаги ---------------------------------------------------------------

# названия, совпадающие с обычными словами и фамилиями: считаются только в кавычках
_QUOTED_ONLY = {"LENT", "MGNT", "PLZL", "SMLT", "SFIN", "ETLN", "POSI", "ASTR", "KLVZ", "NAUK",
                "DIOD", "BLNG", "IRKT", "ZAYM", "LEAS", "ZVEZ", "SVET", "KROT", "MDMG"}
# РБК — источник, а не эмитент; «ГАЗ» — газ; Мосбиржа — площадка (тикер ставит хэштег)
_NO_NAME = {"RBCM", "GAZA", "MOEX", "ZILL", "EVRZ"}
_ALIASES = {
    "SBER": r"(?:Сбер|СБЕР)(?i:а|у|ом|е|банк\w{0,2})?", "GMKN": r"Норникел[ьяюе]м?", "VTBR": r"ВТБ",
    "MAGN": r"ММК", "T": r"Т-Технологи\w+|Т-Банк\w{0,2}", "POSI": r"Positive Technologies|Группа Позитив",
    "ASTR": r"Групп[аыуе] Астра", "SMLT": r"ГК «?Самол[её]т", "AFKS": r"АФК", "OZON": r"Ozon",
    "VKCO": r"VK|ВК", "HEAD": r"HeadHunter|Хэдхантер\w{0,2}", "X5": r"X5", "TRNFP": r"Транснефт[ьи]",
    "MGNT": r"ритейлер\w* «?Магнит", "WUSH": r"ВУШ", "BELU": r"Новабев\w*",
}


# банк как источник сведений, а не предмет новости: «— Сбер», «— ДОМ.РФ - ТАСС», «аналитики ВТБ»
_PUBLISHERS = r"(?:Газпромбанк\w*|Газпром|Сбер\w*|ВТБ|Альфа[- ]Банк\w*|ДОМ\.РФ|Мосбирж\w*)"
_SOURCE_TAIL = re.compile(rf"[—–-]\s*{_PUBLISHERS}(?=\s*(?:$|[—–-]\s*\S+\s*$))", re.M)
_ATTRIBUTION = re.compile(rf"(?i:аналитик\w*|эксперт\w*|стратег\w*|по данным|по оценк\w+)\s+«?{_PUBLISHERS}»?")


def _declined(name: str) -> str:
    """Шаблон названия с падежными окончаниями русских слов."""
    words = []
    for w in name.split():
        if re.search(r"[а-яё]{3}$", w, re.I):
            stem = w[:-1] if w[-1] in "аяьйАЯЬЙ" else w
            words.append(re.escape(stem) + "(?i:ь|ью|и|а|ы|е|у|ой|я|ю|ом|ем)?")
        else:
            words.append(re.escape(w))
    return r"[\s-]+".join(words)


def build_dictionary(shares: list[dict]) -> dict:
    """Словарь бумаг из public/data/tinvest_shares.json["data"]: тикеры, секторы, шаблоны названий."""
    sectors = {s["ticker"]: s.get("sector") for s in shares if s.get("ticker")}
    names = []
    for s in shares:
        ticker, name = s.get("ticker"), (s.get("name") or "").strip()
        if not ticker or ticker in _NO_NAME or re.search(r"привилег|акции| ап$|-ап", name, re.I):
            continue
        name = re.sub(r"^(ГК|Группа) |^Банк (?=[А-Я]{3})| (Групп|Груп|Group)$", "", name)
        if len(name) < 3:
            continue
        if ticker in _QUOTED_ONLY:
            names.append((len(name), ticker, rf"[«\"](?i:{_declined(name)})[»\"]"))
        else:
            # регистр важен («Озон», но не «озон»); сплошные ЗАГЛАВНЫЕ и их обычное написание тоже ловим
            variants = {name, name.upper(), name.capitalize() if name.isupper() else name}
            names.append((len(name), ticker, "|".join(sorted(map(_declined, variants)))))
    for ticker, pattern in _ALIASES.items():
        if ticker in sectors:
            names.append((len(pattern.split("|")[0]), ticker, pattern))
    names.sort(key=lambda x: -x[0])                      # «Газпром нефть» раньше «Газпром»
    return {"sectors": sectors,
            "names": [(t, re.compile(rf"(?<![\w-])(?:{pattern})(?![\w-])")) for _, t, pattern in names]}


def find_tickers(text: str, dictionary: dict) -> list[str]:
    """Тикеры Мосбиржи в тексте: хэштеги, затем названия компаний."""
    sectors = dictionary["sectors"]
    found = [h for h in _HASHTAG.findall(text) if h in sectors and (h != "T" or "🇷🇺" in text)]
    # «— Газпром», «— Мосбиржа» в конце строки — источник сведений, а не предмет новости
    rest = _ATTRIBUTION.sub(" ", _SOURCE_TAIL.sub(" ", _HASHTAG.sub(" ", text)))
    for ticker, rx in dictionary["names"]:
        rest, n = rx.subn(" ", rest)
        if n:
            found.append(ticker)
    return list(dict.fromkeys(found))


# --- темы и фильтр -----------------------------------------------------------

_CRYPTO = _rx(r"#крипто|#(?:btc|eth)\b|биткоин|биткойн|криптовалют|криптобирж|стейблкоин|токенизир|\bbtc\b")
_JUNK = _rx(r"#event\b|#спорт|#происшестви|вебинар|конференци[яию] по трейдингу|подписывай|подпишитесь|"
            r"промокод|розыгрыш|\berid\b|#реклама|на правах рекламы|(?-i:КАЛЕНДАРЬ НА|ВПЕРЕДИ)")
_AD_LINK = _rx(r"^https?://(?:t\.me|telegram\.me)/(?:\+|joinchat|[\w]+/?(?:\?.*)?$)|(?:[?&]|&amp;)erid=")
_WAR = _rx(r"#геополитика|#война|#нато|#украина")
_MILITARY = _rx(r"\bБПЛА\b|обстрел|ракетн\w+ удар|\bВСУ\b|минобороны")
_FOREIGN_FLAG = re.compile("(?!\U0001F1F7\U0001F1FA)[\U0001F1E6-\U0001F1FF]{2}")
_RUSSIA = _rx(r"🇷🇺|#россия|\bРФ\b|росси[йяюи]|\bрубл[ьяюе]|мосбирж|московск\w+ бирж|минфин|\bофз\b|"
              r"банк\w? росси|набиуллин")
_COMMODITY_TICKERS = {"BRENT", "WTI", "GOLD", "SILVER", "URALS", "NATGAS", "TTF"}

_INFLATION = _rx(r"инфляци|#ипц\b|\bИПЦ\b")
_RATE = _rx(r"ключев\w+ ставк|#дкп|денежно-кредитн")
_CB = _rx(r"\bЦБ\b|банк\w? росси|набиуллин")
_DIVIDEND = _rx(r"дивиденд")
_REPORT = _rx(r"\bМСФО\b|\bРСБУ\b|выручк|чист\w+ (?:прибыл|убыт)|\bEBITDA\b")
_PLACEMENT = _rx(r"\b(?:IPO|SPO)\b|байб[эе]к|buyback|обратн\w+ выкуп|допэмисси|делистинг|оферт|"
                 r"размещени\w+ (?:акций|облигаций)")
_SANCTIONS = _rx(r"санкци|\bSDN\b|конфискац|заморож\w+ актив|#нерезы")
# АКРА и «Эксперт РА» — только при рейтинговом действии: иначе это просто источник прогноза
_BONDS = _rx(r"\bОФЗ\b|облигаци|дефолт|\bкупон|кредитн\w+ рейтинг|#рейтинг|"
             r"(?:АКРА|Эксперт РА) (?:понизи|повыси|присвои|подтверди|отозва)")
_FX = _rx(r"курс\w* (?:рубл|доллар|юан|валют)|(?:ослаблен|укреплен)\w+ рубл|рубл\w+ (?:ослаб|укреп)|"
          r"#fx\b|CNYRUB|USDRUB")
_MARKET = _rx(r"мосбирж|московск\w+ бирж|спб бирж|\bIMOEX\b|\bRGBI\b|фондов\w+ рынк|#торги|капитализац")
_TAX = _rx(r"налог|\bНДФЛ\b|\bИИС\b")
_COMMODITIES = (
    ("gold", _rx(r"золот(?:о|а|у|ом|е)\b|#золото|\bgold\b|серебр[оау]\b|#серебро")),
    ("gas", _rx(r"\bгаз(?:а|у|ом|е)?\b|\bСПГ\b|#газ\b|\bTTF\b")),
    ("oil", _rx(r"нефт[ьией]|\bbrent\b|\burals\b|\bОПЕК|\bbpd\b|баррел|бензин|топлив")),
    ("metals", _rx(r"#медь|\bмед(?:ь|и|ью)\b|алюмини|никел[ьяе]|паллади|платин|\bстал[ьи]\b|"
                   r"металл|\bуран(?:а|ом)?\b")),
)
_RATE_DECISION = _rx(r"(?:сохрани|повыси|снизи|понизи|решени|установи)\w*.{0,60}ключев\w+ ставк|"
                     r"ключев\w+ ставк.{0,60}(?:сохран|повы|сниж|понж|составит)|СТАВКА ЦБ\s*=")

_SECTOR_PHOTO = {"energy": "oil", "materials": "metals", "utilities": "power", "industrials": "transport",
                 "consumer": "retail", "it": "tech", "telecom": "telecom", "real_estate": "realestate",
                 "financial": "bank"}
_TICKER_PHOTO = {**dict.fromkeys(("GAZP", "NVTK", "YAKG", "RTGZ"), "gas"),
                 **dict.fromkeys(("PLZL", "UGLD", "SELG", "LNZL", "BRZL"), "gold"),
                 **dict.fromkeys(("PHOR", "AKRN", "KAZT", "NKNC", "KZOS", "VLHZ"), "chemicals"),
                 **dict.fromkeys(("RAGR", "GCHE", "AQUA"), "agro")}


def classify(text: str, dictionary: dict, links: tuple | list = ()) -> dict | None:
    """Фильтр и разметка поста: None — не берём, иначе {tickers, topic, photo, important}."""
    if _CRYPTO.search(text) or _JUNK.search(text) or any(_AD_LINK.search(u) for u in links):
        return None
    tickers = find_tickers(text, dictionary)
    if not tickers and (_WAR.search(text) or _MILITARY.search(text)):
        return None
    russia = bool(tickers or _RUSSIA.search(text))
    foreign_ticker = any(re.fullmatch(r"[A-Z0-9]{1,8}", h) and re.search("[A-Z]", h)
                         and h not in dictionary["sectors"] and h not in _COMMODITY_TICKERS | {"IMOEX", "RGBI"}
                         and not h.endswith("RUB")
                         for h in _HASHTAG.findall(text))
    if not russia and foreign_ticker:
        return None

    commodity = next((k for k, rx in _COMMODITIES if rx.search(text)), None)
    hit = {name: bool(rx.search(text)) for name, rx in (
        ("inflation", _INFLATION), ("rate", _RATE), ("cb", _CB), ("dividend", _DIVIDEND),
        ("report", _REPORT), ("placement", _PLACEMENT), ("sanctions", _SANCTIONS), ("bonds", _BONDS),
        ("fx", _FX), ("market", _MARKET), ("tax", _TAX))}
    # сырьё важно и без связи с РФ (но не в новости про чужую страну без цен и рынка), остальное — только с ней
    if not tickers and not commodity and not (russia and any(hit.values())):
        return None
    if not russia and not commodity:
        return None
    if not russia:
        hit = dict.fromkeys(hit, False)

    # «неисполнение» без эмитента — обычно не про долг
    default = bool(tickers and re.search("дефолт|неисполнени", text, re.I))
    hit["bonds"] = hit["bonds"] or default
    company = bool(hit["dividend"] or hit["report"] or hit["placement"])
    if hit["rate"] or hit["inflation"]:
        topic = "rate"
    elif hit["bonds"]:
        topic = "bonds"
    elif tickers or company:
        topic = "companies"
    elif commodity and not (hit["sanctions"] or hit["market"] or hit["tax"] or hit["fx"]):
        topic = "commodities"
    else:
        topic = "market"

    by_ticker = None
    if tickers:
        by_ticker = _TICKER_PHOTO.get(tickers[0]) or _SECTOR_PHOTO.get(dictionary["sectors"].get(tickers[0]))
    photo = next((p for p, on in (
        ("inflation", hit["inflation"]), ("rate", hit["rate"]), ("dividends", hit["dividend"]),
        ("sanctions", hit["sanctions"]), ("bonds", hit["bonds"])) if on), None)
    photo = photo or by_ticker or commodity or ("currency" if hit["fx"] else "bank" if hit["cb"] else "market")

    important = bool(hit["inflation"] or (russia and _RATE_DECISION.search(text))
                     or default or (tickers and (hit["dividend"] or hit["report"])))
    return {"tickers": tickers, "topic": topic, "photo": photo, "important": important}


# --- MarketTwits --------------------------------------------------------------

class _Feed(HTMLParser):
    """Разбор ленты t.me/s: id, время, текст и ссылки каждого сообщения."""

    def __init__(self, channel: str = CHANNEL):
        super().__init__(convert_charrefs=True)
        self.channel = channel
        self.posts: list[dict] = []
        self._depth = 0          # вложенность div внутри текста поста, 0 — вне текста

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        classes = (a.get("class") or "").split()
        post = a.get("data-post") or ""
        m = re.fullmatch(rf"{self.channel}/(\d+)", post, re.I)
        if m:
            self.posts.append({"id": int(m.group(1)), "time": None, "text": "", "links": []})
            self._depth = 0
        if not self.posts:
            return
        cur = self.posts[-1]
        if tag == "div":
            if self._depth:
                self._depth += 1
            elif "js-message_text" in classes:       # цитата-ответ имеет другой класс
                self._depth = 1
        elif tag == "br" and self._depth:
            cur["text"] += "\n"
        elif tag == "a":
            if (self._depth or "tgme_widget_message_link_preview" in classes) and a.get("href"):
                cur["links"].append(a["href"])
        elif tag == "time" and a.get("datetime"):
            cur["time"] = a["datetime"]

    def handle_endtag(self, tag):
        if tag == "div" and self._depth:
            self._depth -= 1

    def handle_data(self, data):
        if self._depth:
            self.posts[-1]["text"] += data


def parse_telegram(page: str, channel: str = CHANNEL) -> list[dict]:
    """HTML ленты -> [{id: int, time: datetime UTC, text: str, links: [str]}]; без времени — пропуск."""
    feed = _Feed(channel)
    feed.feed(page)
    out = []
    for p in feed.posts:
        try:
            p["time"] = dt.datetime.fromisoformat(p["time"]).astimezone(dt.timezone.utc)
        except (TypeError, ValueError):
            continue
        out.append(p)
    return out


def telegram_item(post: dict, dictionary: dict) -> dict | None:
    """Пост -> запись news.json или None (отфильтрован)."""
    meta = classify(post["text"], dictionary, post["links"])
    title = clean_title(post["text"])
    if meta is None or not title:
        return None
    origin = next((u for u in map(_http_url, post["links"])
                   if u and urlsplit(u).hostname not in ("t.me", "telegram.me", "telegram.org", "max.ru")), None)
    return {"id": f"mt-{post['id']}", "time": post["time"].isoformat(timespec="seconds"), "title": title,
            "url": f"https://t.me/{CHANNEL}/{post['id']}", "source": "MarketTwits", "origin_url": origin, **meta,
            # служебные поля для core/data/news_editor (хэштеги нужны правилам фильтра); в news.json не попадают
            "_raw": post["text"], "_links": list(post["links"])}


# --- Банк России ---------------------------------------------------------------

_CBR_SKIP_CATEGORIES = {"Базы данных", "Документы"}
_CBR_JUNK = _rx(r"^(?:условия|информация о|реестр|проект|решения банка|динамическ|сведения|сводн|календарь|"
                r"[«\"]?вестник|параметры|методическ|указание|положение|перечень|список|разработка)")
_CBR_STRONG = _rx(r"ключев\w+ ставк|инфляци|денежно-кредитн|резюме обсуждения|о ч[её]м говорят тренды|"
                  r"обзор (?:финансовой стабильности|рисков|банковского сектора|рынка|ключевых показателей "
                  r"(?:брокеров|управляющих|профессиональных))|комментари\w+.{0,40}(?:инфляц|ставк)")
_CBR_MARKET = _rx(r"ценн\w+ бумаг|инвестор|эмитент|брокер|бирж|\bIPO\b|\bакци[йяи]|облигаци|фондов\w+ рынк|"
                  r"финансов\w+ рынк|банк России (?:принял|повысил|снизил|сохранил|установил|вв[её]л|продлил)")


def cbr_item(title: str, link: str, guid: str, pub: str, category: str) -> dict | None:
    """Элемент RSS ЦБ -> запись news.json или None (служебное)."""
    title = _initials(_unshout(" ".join(title.split())))
    strong = bool(_CBR_STRONG.search(title))
    if (category in _CBR_SKIP_CATEGORIES or _CBR_JUNK.search(title) or not _http_url(link)
            or not (strong or (category != "Статистика" and _CBR_MARKET.search(title)))):
        return None
    try:
        when = parsedate_to_datetime(pub).astimezone(dt.timezone.utc)
    except (TypeError, ValueError):
        return None
    inflation = bool(_INFLATION.search(title))
    rate = inflation or bool(_RATE.search(title))
    bonds = bool(_BONDS.search(title))
    return {"id": "cbr-" + hashlib.sha1(f"{guid or link}|{pub}".encode()).hexdigest()[:12],
            "time": when.isoformat(timespec="seconds"), "title": title, "url": link, "source": "Банк России",
            "origin_url": None, "tickers": [], "topic": "rate" if rate else "bonds" if bonds else "market",
            "photo": "inflation" if inflation else "rate" if rate else "bonds" if bonds else "bank",
            "important": inflation or bool(_RATE_DECISION.search(title))}


def parse_cbr_rss(xml: str) -> list[dict]:
    root = ET.fromstring(re.sub(r"^﻿?\s*<\?xml[^>]*\?>", "", xml))
    nodes = root.findall("./channel/item")
    if not nodes:
        raise ValueError("в RSS ЦБ нет записей")
    items = (cbr_item(*(n.findtext(f) or "" for f in ("title", "link", "guid", "pubDate", "category")))
             for n in nodes)
    return [i for i in items if i]


# --- загрузка и объединение ------------------------------------------------------

def _get(url: str, params: dict | None = None) -> str:
    for attempt in range(3):
        try:
            r = requests.get(url, params=params, timeout=20,
                             headers={"User-Agent": "Mozilla/5.0 invest-platform/0.1"})
            r.raise_for_status()
            return r.content.decode("utf-8-sig", errors="replace")
        except requests.RequestException:
            if attempt == 2:
                raise
            time.sleep(2 * (attempt + 1))


def fetch_markettwits(dictionary: dict, hours: int = 26, max_pages: int = 10, pause: float = 1.0) -> list[dict]:
    """Отфильтрованные посты примерно за сутки. Сбой не первой страницы — отдаётся уже полученное."""
    since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours)
    posts, before = [], None
    for page in range(max_pages):
        try:
            batch = parse_telegram(_get(TG_URL, {"before": before} if before else None))
        except requests.RequestException:
            if page == 0:
                raise
            break
        if page == 0 and not any(p["text"] for p in batch):   # блокировка или смена вёрстки — сбой, а не «нет новостей»
            raise ValueError("в ленте t.me нет сообщений с текстом")
        if not batch:
            break
        posts += batch
        before = min(p["id"] for p in batch)
        if min(p["time"] for p in batch) < since:
            break
        time.sleep(pause)
    return [i for i in (telegram_item(p, dictionary) for p in posts) if i]


def fetch_cbr() -> list[dict]:
    return parse_cbr_rss(_get(CBR_RSS))


def _tokens(title: str) -> tuple[set, set]:
    words = set(re.findall(r"[+-]?\d+(?:[.,]\d+)?|[^\W\d]+", title.lower()))
    return words, {w for w in words if w[-1].isdigit()}


def merge(old: list[dict], new: list[dict], now: dt.datetime | None = None) -> list[dict]:
    """Объединение: дубли по id (новая версия поста заменяет) и по почти тому же тексту в пределах
    суток (остаётся ранний); общие не старше KEEP_DAYS, о бумагах — KEEP_DAYS_TICKERS, не больше MAX_ITEMS, новые первыми."""
    now = now or dt.datetime.now(dt.timezone.utc)
    by_id = {i["id"]: i for i in [*old, *new]}
    kept: list[tuple] = []
    for item in sorted(by_id.values(), key=lambda i: (i["time"], i["id"])):
        when = dt.datetime.fromisoformat(item["time"])
        if when < now - dt.timedelta(days=KEEP_DAYS_TICKERS if item.get("tickers") else KEEP_DAYS):
            continue
        words, numbers = _tokens(item["title"])
        # разные числа — разные новости («IMOEX = -0.3%» и «IMOEX = +1.2%»)
        if any(when - w < dt.timedelta(hours=24) and numbers == n
               and len(words & s) >= 0.8 * len(words | s) for w, s, n, _ in kept):
            continue
        kept.append((when, words, numbers, item))
    return [k[3] for k in reversed(kept)][:MAX_ITEMS]
