"""
Витрина банковских вкладов: эффективная ставка и доход (web/CONTRACT.md, раздел «Вклады»),
нормализация записей агрегаторов (Сравни, Банки.ру, Финуслуги) и объединение дублей.

Формулы (r — НОМИНАЛЬНАЯ годовая ставка, доля; T = term_days / 365; m — капитализаций в год,
CAP_PER_YEAR; дробное m·T — по формуле со степенью, без округления):

    G = (1 + r/m)^(m·T)            — множитель за срок с капитализацией (сложные проценты);
    G = 1 + r·T                    — без капитализации (простые проценты, «none»);
    eff_simple = (G − 1) / T       — доходность за срок в пересчёте на год (простая годовая; так
                                     эффективную ставку показывают банки и агрегаторы);
    eff_apy    = G^(1/T) − 1       — сложная годовая ставка (APY / эффективная годовая ставка, EAR);
    доход на сумму S = S·(G − 1).  Налог не учитывается.

Это стандартные определения: сложные проценты с периодической капитализацией и эффективная годовая
ставка (Effective Annual Rate / APY; см., напр., CFA Institute, «The Time Value of Money»).
Тот же расчёт — в web/lib/deposits.js (формулы совпадают).

Нормализация: на вход — уже извлечённые словари источников (core/data/deposits_sources.py);
сети здесь нет. Выход normalize_* — «записи источника» с полями контракта плюс служебные
поля (начинаются с «_»: имена банка для склейки, лицензия, ИНН, логотип), их убирает merge_deposits.
"""
from __future__ import annotations

import math
import re
from typing import Any, Iterable, Optional

# ------------------------------------------------------------------ формулы
CAP_PER_YEAR: dict[str, int] = {"daily": 365, "monthly": 12, "quarterly": 4, "semiannual": 2,
                                "annual": 1, "none": 0}
CAPITALIZATIONS = tuple(CAP_PER_YEAR)
PAYOUTS = ("end", "monthly", "quarterly", "semiannual", "annual")
DAYS_IN_YEAR = 365


def _years(term_days: float) -> float:
    t = float(term_days) / DAYS_IN_YEAR
    if not t > 0:
        raise ValueError(f"срок вклада должен быть положительным: {term_days}")
    return t


def growth_factor(rate: float, term_days: float, capitalization: str) -> float:
    """Множитель за срок G: с капитализацией m раз в год (1 + r/m)^(m·T), без капитализации 1 + r·T.

    Сложные проценты с периодической капитализацией (compound interest, nominal rate r
    compounded m times per year); T = term_days / 365. Неизвестная капитализация — ValueError."""
    if capitalization not in CAP_PER_YEAR:
        raise ValueError(f"неизвестная капитализация: {capitalization!r}")
    t = _years(term_days)
    r = float(rate)
    m = CAP_PER_YEAR[capitalization]
    if m == 0:
        return 1.0 + r * t
    return (1.0 + r / m) ** (m * t)


def effective_rate_simple(rate: float, term_days: float, capitalization: str) -> float:
    """Эффективная ставка «за срок, в пересчёте на год»: (G − 1) / T — доход за срок,
    приведённый к году простым делением (так эффективную ставку раскрывают банки)."""
    return (growth_factor(rate, term_days, capitalization) - 1.0) / _years(term_days)


def effective_rate_apy(rate: float, term_days: float, capitalization: str) -> float:
    """Эффективная сложная годовая ставка (APY / EAR): G^(1/T) − 1."""
    return growth_factor(rate, term_days, capitalization) ** (1.0 / _years(term_days)) - 1.0


def deposit_income(amount: float, rate: float, term_days: float, capitalization: str) -> float:
    """Доход по вкладу на сумму S за срок: S·(G − 1), без налога."""
    return float(amount) * (growth_factor(rate, term_days, capitalization) - 1.0)


# ------------------------------------------------------------------ общие помощники
SOURCE_META = {
    "sravni": {"name": "Сравни", "url": "https://www.sravni.ru/vklady/"},
    "banki": {"name": "Банки.ру", "url": "https://www.banki.ru/products/deposits/"},
    "finuslugi": {"name": "Финуслуги", "url": "https://finuslugi.ru/vklady"},
}
SOURCE_ORDER = ("sravni", "banki", "finuslugi")
# приоритет источника для условий вклада (капитализация, выплата, пополнение…): у Банки.ру и
# Финуслуг они структурированы, у Сравни — только теги
FIELD_PRIORITY = ("banki", "finuslugi", "sravni")
# приоритет для названия банка и логотипа на витрине (короткие названия Сравни)
BANK_PRIORITY = ("sravni", "banki", "finuslugi")
MISMATCH = 0.001                    # 0,1 п.п. — порог rate_mismatch
RATE_MIN, RATE_MAX = 0.0001, 0.6    # доля; вне — ошибка данных
TERM_MAX = 3660                     # дней
AMOUNT_UNLIMITED = 1e11             # ₽; не меньше — «без ограничения» (None)

FIELDS = ["id", "bank", "bank_inn", "bank_logo", "name", "term_days", "rate", "rate_min",
          "amount_min", "amount_max", "capitalization", "payout", "replenish", "withdraw",
          "early_close", "online", "new_clients_only", "conditions", "sources", "rate_mismatch", "via"]

_PERIOD_WORDS = (
    ("ежедн", "daily"), ("день", "daily"), ("daily", "daily"),
    ("ежемес", "monthly"), ("месяц", "monthly"), ("monthly", "monthly"),
    ("кварт", "quarterly"), ("quarter", "quarterly"),
    ("полгода", "semiannual"), ("полугод", "semiannual"), ("half", "semiannual"),
    ("ежегод", "annual"), ("год", "annual"), ("annual", "annual"), ("year", "annual"),
)


def period_code(text: Any) -> Optional[str]:
    """Периодичность из текста источника («ежемесячно», «MONTHLY», «раз в полгода»…) ->
    daily/monthly/quarterly/semiannual/annual; «в конце срока» и непонятное -> None."""
    if not isinstance(text, str):
        return None
    s = text.strip().lower()
    if not s or "конце" in s or "end" in s:
        return None
    m = re.search(r"(\d+)\s*(?:-?х\s*)?мес", s)       # «раз в 3 месяца», «каждые 6 месяцев»
    if m:
        return {1: "monthly", 3: "quarterly", 6: "semiannual", 12: "annual"}.get(int(m.group(1)))
    for word, code in _PERIOD_WORDS:
        if word in s:
            return code
    return None


def payout_code(text: Any) -> Optional[str]:
    """Выплата процентов: «в конце срока» / IN_THE_END -> "end", ежемесячно -> "monthly",
    ежеквартально -> "quarterly", раз в полгода -> "semiannual", ежегодно -> "annual";
    иное (ежедневно, непонятное) -> None."""
    if not isinstance(text, str):
        return None
    s = text.strip().lower()
    if "конце" in s or "in_the_end" in s or s == "end":
        return "end"
    p = period_code(s)
    return p if p in PAYOUTS else None


def _num(x: Any) -> Optional[float]:
    if x is None or isinstance(x, bool):
        return None
    if isinstance(x, str):
        x = x.strip().replace(",", ".").replace("\xa0", "").replace(" ", "")
        if not x:
            return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _pct(x: Any) -> Optional[float]:
    """Проценты источника -> доля, округление до 6 знаков; вне [RATE_MIN, RATE_MAX] -> None."""
    v = _num(x)
    if v is None:
        return None
    r = round(v / 100.0, 6)
    return r if RATE_MIN <= r <= RATE_MAX else None


def _amount(x: Any) -> Optional[float]:
    """Сумма, ₽: целое число, если без копеек; 0, отрицательное, нечисло и «без ограничения»
    (≥ AMOUNT_UNLIMITED, напр. 9 999 999 999 999,99 у Финуслуг) -> None."""
    v = _num(x)
    if v is None or v <= 0 or v >= AMOUNT_UNLIMITED:
        return None
    return int(v) if v == int(v) else round(v, 2)


def _str(x: Any) -> Optional[str]:
    if not isinstance(x, str):
        return None
    s = re.sub(r"\s+", " ", x).strip()
    return s or None


def _get(d: Any, *path: Any) -> Any:
    for k in path:
        if isinstance(d, dict):
            d = d.get(k)
        elif isinstance(d, list) and isinstance(k, int) and -len(d) <= k < len(d):
            d = d[k]
        else:
            return None
    return d


def _days(notation: Any) -> Optional[int]:
    """Срок «91d» / «6m» / «1y» / составной «1y6m», «2y3m», «1y15d» / 91 -> дни
    (год = 365, месяц = 365/12 дня; части складываются, округление — один раз по сумме)."""
    if isinstance(notation, (int, float)) and not isinstance(notation, bool):
        v = int(notation)
        return v if v > 0 else None
    if not isinstance(notation, str):
        return None
    s = notation.strip().lower().replace(" ", "")
    if re.fullmatch(r"\d+(?:[.,]\d+)?", s):
        s += "d"
    parts = re.findall(r"(\d+(?:[.,]\d+)?)([dmyдмг])", s)
    if not parts or "".join(n + u for n, u in parts) != s:
        return None
    per = {"d": 1, "д": 1, "m": 365 / 12, "м": 365 / 12, "y": 365, "г": 365}
    days = int(round(sum(float(n.replace(",", ".")) * per[u] for n, u in parts)))
    return days if days > 0 else None


def _uniq(items: Iterable[Optional[str]]) -> list[str]:
    out: list[str] = []
    for s in items:
        s = _str(s)
        if s and s not in out:
            out.append(s)
    return out


_TRANSLIT = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
                     ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p",
                      "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya"]))


def slug(text: Any) -> str:
    """Латинский slug: транслитерация, нижний регистр, всё прочее -> «-»."""
    s = "".join(_TRANSLIT.get(ch, ch) for ch in str(text or "").lower())
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s or "x"


_LEGAL = {"пао", "ао", "зао", "оао", "ооо", "нко", "акб", "кб", "ак", "кбэр", "банк", "bank", "россии",
          "коммерческий", "акционерный", "публичное", "акционерное", "общество", "мфо"}
# короткие и полные названия одного банка у разных агрегаторов
_BANK_ALIASES = {
    "гпб": "газпром", "тинькофф": "т", "tбанк": "т", "бжф": "жилищногофинансирования",
    "мкб": "московскийкредитный", "псб": "промсвязь", "рсхб": "россельхоз",
    "ozon": "озон", "втбпао": "втб", "сбер": "сбер", "ренессанскредит": "ренессанс",
    "хоумкредит": "хоум", "зираатмосква": "зираат", "sbi": "эсбиай", "почто": "почта", "атб": "азиатскотихоокеанский", "хоумкредитэндфинанс": "хоум", "мтсбанк": "мтс", "уралсиб": "уралсиб",
}


def bank_key(name: Any) -> Optional[str]:
    """Нормализованное название банка для склейки: без организационно-правовой формы, кавычек,
    знаков и слова «банк» (в т. ч. в конце слова: «Газпромбанк» -> «газпром»); синонимы — _BANK_ALIASES."""
    if not isinstance(name, str):
        return None
    s = re.sub(r"\([^)]*\)", " ", name.lower().replace("ё", "е"))   # «(АТБ)», «(Россия)», «(АО)»
    tokens = re.findall(r"[a-zа-я0-9]+", s)
    out = []
    for t in tokens:
        if t in _LEGAL:
            continue
        if t.endswith("банк") and len(t) > 4:
            t = t[:-4]
        elif t.endswith("bank") and len(t) > 4:
            t = t[:-4]
        out.append(t)
    key = "".join(out)
    if not key:
        return None
    return _BANK_ALIASES.get(key, key)


def name_key(name: Any) -> str:
    """Нормализованное название вклада: нижний регистр, ё -> е, без кавычек, знаков и слова «вклад»."""
    s = str(name or "").lower().replace("ё", "е")
    tokens = [t for t in re.findall(r"[a-zа-я0-9]+", s) if t not in {"вклад", "депозит"}]
    return "".join(tokens)


def clean_bank_name(name: Any) -> Optional[str]:
    """«ПАО КБ "ЦЕНТР-ИНВЕСТ"» -> «ЦЕНТР-ИНВЕСТ»: убирает ОПФ в начале/конце и кавычки."""
    s = _str(name)
    if not s:
        return None
    s = re.sub(r"\((?:пао|ао|зао|оао|ооо)\)", "", s, flags=re.I)
    s = re.sub(r'[«»"“”„]', "", s)
    s = re.sub(r"^(?:(?:ПАО|АО|ЗАО|ОАО|ООО|НКО|АКБ|КБ|Банк)\s+)+", "", s.strip(), flags=re.I)
    s = re.sub(r"\s+(?:ПАО|АО|ЗАО|ОАО|ООО)$", "", s.strip(), flags=re.I)
    return _str(s)


def _source_entry(source: str, url: Optional[str], rate: Optional[float], source_rate: Optional[float]) -> dict:
    """Элемент sources[]: ставка «как у источника». Если номинальной ставки у источника нет, а его ставка —
    эффективная (Сравни у вкладов с капитализацией), добавляется rate_kind: "effective"; нет поля — номинальная."""
    entry = {"id": source, "url": url, "rate": source_rate if source_rate is not None else rate}
    if rate is None and source_rate is not None:
        entry["rate_kind"] = "effective"
    return entry


def _record(source: str, *, bank: Optional[str], name: Optional[str], term_days: Optional[int],
            rate: Optional[float], url: Optional[str], source_rate: Optional[float] = None,
            bank_names: Iterable[Optional[str]] = (), license: Any = None, inn: Any = None,
            logo: Optional[str] = None, **fields: Any) -> Optional[dict]:
    """Запись источника с полями контракта; None — если не хватает банка, названия или срока.
    rate=None допустимо (номинальной ставки у источника нет) — такая запись только дополняет
    sources[] найденного у других источников вклада."""
    if not bank or not name or not term_days or not (0 < int(term_days) <= TERM_MAX):
        return None
    lic = _str(str(license)) if license not in (None, "") else None
    inn_s = _str(str(inn)) if inn not in (None, "") else None
    rec = {
        "bank": bank, "name": name, "term_days": int(term_days), "rate": rate,
        "rate_min": fields.get("rate_min"),
        "amount_min": fields.get("amount_min"), "amount_max": fields.get("amount_max"),
        "capitalization": fields.get("capitalization"), "payout": fields.get("payout"),
        "replenish": fields.get("replenish"), "withdraw": fields.get("withdraw"),
        "early_close": fields.get("early_close"), "online": fields.get("online"),
        "new_clients_only": fields.get("new_clients_only"),
        "conditions": _uniq(fields.get("conditions") or []),
        "sources": [_source_entry(source, url, rate, source_rate)],
        "_source": source,
        "_bank_names": _uniq([bank, *bank_names]),
        "_license": lic.lstrip("0") if lic else None,
        "_inn": inn_s, "_logo": _str(logo) if isinstance(logo, str) and logo.startswith("https://") else None,
    }
    return rec


# ------------------------------------------------------------------ Сравни
def normalize_sravni(items: Iterable[dict]) -> list[dict]:
    """Карточки списка вкладов Сравни (JSON эндпоинта списка / __NEXT_DATA__) -> записи источника.

    Ставка у Сравни — «доходность»: доход за выбранный срок на выбранную сумму, пересчитанный на 365
    дней с учётом капитализации и бонусов (подсказка «Ставка» на сайте). Без капитализации она
    совпадает с номинальной (G = 1 + r·T => (G − 1)/T = r), поэтому для вкладов без тега
    capitalization rate = ставка Сравни. Для вкладов с капитализацией номинальной ставки и
    периодичности капитализации в данных нет — rate = None (запись только дополняет sources[]
    того же вклада у Банки.ру / Финуслуг; сама ставка Сравни сохраняется в sources[].rate).
    Накопительные счета (depositType ≠ "deposit") пропускаются. Сумма — та, на которую считал
    Сравни (amount_min/amount_max неизвестны -> None)."""
    out = []
    for it in items or []:
        if not isinstance(it, dict):
            continue
        p = it.get("product") or {}
        b = it.get("bankDetail") or {}
        if p.get("depositType") not in (None, "deposit"):
            continue
        rate_src = None
        for d in p.get("details") or []:
            if isinstance(d, dict) and d.get("type") == "rate":
                rate_src = _pct(d.get("value"))
                break
        if rate_src is None:
            continue
        tags: dict[str, list[str]] = {}
        for t in it.get("tags") or []:
            if isinstance(t, dict) and t.get("type"):
                tags.setdefault(t["type"], []).append(str(t.get("displayValue") or ""))
        capitalized = "capitalization" in tags
        ops = " ".join(tags.get("operations", [])).lower()
        conditions = []
        new_clients = None
        for v in tags.get("advertising", []) + tags.get("floatBonusRate", []) + tags.get("amount", []):
            for part in str(v).split(";"):
                part = _str(part)
                if part:
                    conditions.append(part)
                    if "новых клиент" in part.lower():
                        new_clients = True
        if "preferentialEarlyTerminationRate" in tags:
            conditions.append("Льготное досрочное расторжение")
        bank_alias, prod_alias = b.get("alias"), p.get("alias")
        url = (f"https://www.sravni.ru/bank/{bank_alias}/vklad/{prod_alias}/"
               if bank_alias and prod_alias else SOURCE_META["sravni"]["url"])
        rec = _record(
            "sravni", bank=_str(b.get("bankName")), name=_str(p.get("name")),
            term_days=_days(p.get("seedPeriodDays")),
            rate=None if capitalized else rate_src, source_rate=rate_src, url=url,
            bank_names=[b.get("bankFullName")], inn=b.get("inn"),
            logo=_get(b, "logotypes", "square") or _get(b, "logotypes", "web"),
            capitalization=None if capitalized else "none",
            replenish=True if ("пополн" in ops) else None,
            withdraw=True if ("сняти" in ops) else None,
            early_close=None,
            online=True if "online" in tags else (False if "default" in tags else None),
            new_clients_only=new_clients, conditions=conditions,
        )
        if rec:
            out.append(rec)
    return out


# ------------------------------------------------------------------ Банки.ру
_BANKI_CAP_NONE = 3        # capitalization.id: 1 — есть, 2 — по выбору клиента, 3 — нет
_BANKI_EARLY_PREF = 2      # early_termination_method.id: 1 — по ставке до востребования, 2 — льготное


def _banki_capitalization(row: dict) -> Optional[str]:
    cap = row.get("capitalization") or {}
    cid = cap.get("id")
    if cid == _BANKI_CAP_NONE or (cid is None and str(cap.get("name", "")).lower() == "нет"):
        return "none"
    if cid is None and not cap:
        return None
    periods = row.get("capitalization_periods") or {}
    codes = [period_code(v) for v in (periods.values() if isinstance(periods, dict) else periods)]
    codes = [c for c in codes if c]
    if not codes:       # капитализация есть, периодичность — как у выплаты процентов
        pp = row.get("payment_period_list") or {}
        codes = [period_code(v) for v in (pp.values() if isinstance(pp, dict) else pp)]
        codes = [c for c in codes if c]
    if not codes:
        return None
    # несколько вариантов — самый частый (наибольший доход при той же номинальной ставке)
    return max(codes, key=lambda c: CAP_PER_YEAR[c])


def normalize_banki(rows: Iterable[dict]) -> list[dict]:
    """Строки выдачи Банки.ру (deposit_result_rows: grouped_table JSON-эндпоинта или
    defaultOffersResults.results страницы) -> записи источника, по одной на срок rates_table.

    Номинальная ставка — rates_extremum.rates_table[].rate (ставка банка для лучшей суммы строки
    по сроку from_notation; бонус Банки.ру — отдельно, action_percent, в ставку не входит);
    efficient_rate источника (эффективная с капитализацией) не используется. term_days — нижняя
    граница диапазона срока. Капитализация — capitalization (+ capitalization_periods);
    «по выбору клиента» -> капитализация с пометкой в conditions. Только RUB, без накопительных счетов."""
    out = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        if (row.get("currency_code") or "RUB") != "RUB" or row.get("is_saving_account"):
            continue
        cap = _banki_capitalization(row)
        if cap is None:
            continue
        cap_choice = (row.get("capitalization") or {}).get("id") == 2
        pp = row.get("payment_period_list") or {}
        pays = [payout_code(v) for v in (pp.values() if isinstance(pp, dict) else pp)]
        pays = [p for p in pays if p]
        payout = None
        if cap == "none" or cap_choice:
            payout = next((p for p in pays if p != "end"), None) or (pays[0] if pays else None)
        et = row.get("early_termination_method") or {}
        conditions = []
        if cap_choice:
            conditions.append("Капитализация — по выбору клиента")
        if et.get("id") == _BANKI_EARLY_PREF:
            conditions.append("Льготное досрочное расторжение")
        for flag, text in (("is_new_money", "На новые деньги"), ("is_key_rate_linked", "Ставка привязана к ключевой"),
                           ("is_card_spending", "При тратах по карте банка"), ("is_pension_deposit", "Пенсионный"),
                           ("is_children_deposit", "Детский"), ("is_for_bank_client", "Для клиентов банка")):
            if row.get(flag):
                conditions.append(text)
        ext = row.get("rates_extremum") or {}
        table = ext.get("rates_table") or []
        if not table:
            table = [{"rate": row.get("rate_max"), "from_notation": row.get("period_from")}]
        pu = row.get("product_url")
        url = ("https://www.banki.ru" + pu) if isinstance(pu, str) and pu.startswith("/") and not pu.startswith("//") \
            else SOURCE_META["banki"]["url"]
        amount_min = _amount(ext.get("min_amount") if ext.get("min_amount") is not None else row.get("amount_from"))
        amount_max = _amount(ext.get("max_amount") if ext else row.get("amount_to"))
        for t in table:
            if not isinstance(t, dict):
                continue
            rate = _pct(t.get("rate"))
            term = _days(t.get("from_notation"))
            if rate is None or term is None:
                continue
            rec = _record(
                "banki", bank=_str(row.get("bank_name")), name=_str(row.get("product_name") or row.get("deposit_name")),
                term_days=term, rate=rate, url=url, license=row.get("bank_licence"),
                logo=row.get("bank_logo") or row.get("mobile_bank_logo"),
                amount_min=amount_min, amount_max=amount_max, capitalization=cap, payout=payout,
                replenish=bool(row["is_replenishment_possible"]) if row.get("is_replenishment_possible") is not None else None,
                withdraw=bool(row["is_partial_withdrawal_possible"]) if row.get("is_partial_withdrawal_possible") is not None else None,
                # «по ставке до востребования» -> reduced; «льготное» — условия разные, точнее не сказать
                # (пометка — в conditions)
                early_close="reduced" if et.get("id") == 1 else None,
                online=bool(row["is_online_opening_possible"]) if row.get("is_online_opening_possible") is not None else None,
                new_clients_only=bool(row["is_new_client"]) if row.get("is_new_client") is not None else None,
                conditions=conditions,
            )
            if rec:
                term_to = _days(t.get("to_notation"))
                if term_to and term_to > term:
                    rec["_term_to"] = term_to      # диапазон срока строки сетки (для склейки соседних сроков)
                out.append(rec)
    return out


# ------------------------------------------------------------------ Финуслуги
MOSCOW_GEO_ID = 77          # geoRegionId Москвы в справочнике регионов Финуслуг
_FU_EARLY = {"ON_DEMAND": "reduced", "WITHOUT_RECALCULATION_OF_INTEREST": "rate_kept"}


def _fu_bic(x: Any) -> Optional[str]:
    s = re.sub(r"\D", "", str(x or ""))
    return s.lstrip("0") or None


def normalize_finuslugi(products: Iterable[dict], banks: Iterable[dict] = ()) -> list[dict]:
    """Вклады платформы Финуслуг (products JSON /api/v1/deposits/active) -> записи источника.

    banks — справочник банков со страницы /vklady (name, license, bic/bics, logo_mob,
    legal_entities): по БИК добавляет короткое название, лицензию и логотип для склейки.
    Ставки — options[].currencies[RUB].rates[]: номинальные minimumRate/maximumRate по диапазону сумм
    и сроку minimumPeriod (дней); rate = максимум, rate_min = минимум по суммам на этот срок.
    Капитализация — interestPayments.method == CAPITALISATION с периодом (MONTHLY …), иначе none;
    выплата — период остальных способов (IN_THE_END -> end). Регион: если у продукта есть regions —
    только с Москвой (geo 77). Накопительные счета (asSavingAccount, срок TERMLESS) пропускаются."""
    by_bic: dict[str, dict] = {}
    for b in banks or []:
        if not isinstance(b, dict):
            continue
        for bic in [b.get("bic"), *(b.get("bics") or [])]:
            k = _fu_bic(bic)
            if k:
                by_bic[k] = b
    out = []
    for p in products or []:
        if not isinstance(p, dict) or p.get("archive") or p.get("active") is False or p.get("asSavingAccount"):
            continue
        regions = p.get("regions")
        if isinstance(regions, list) and regions and MOSCOW_GEO_ID not in regions:
            continue
        bank_info = by_bic.get(_fu_bic(p.get("bic")) or "", {})
        bank = _str(bank_info.get("name")) or clean_bank_name(p.get("bankDisplayName") or p.get("bankFullName"))
        legal = [e.get("name") for e in bank_info.get("legal_entities") or [] if isinstance(e, dict)]
        url = (f"https://finuslugi.ru/vklady/{p['internalUrl']}" if p.get("internalUrl")
               else SOURCE_META["finuslugi"]["url"])
        conditions = []
        new_clients = None
        if p.get("promo"):
            conditions.append("Промо для новых клиентов Финуслуг")
            new_clients = True
        for t in p.get("tags") or []:
            title = _str(t.get("title")) if isinstance(t, dict) else None
            if title and title.lower() != "промо":
                conditions.append(title)
        for o in p.get("options") or []:
            if not isinstance(o, dict) or o.get("active") is False:
                continue
            if _get(o, "duration", "duration") == "TERMLESS":
                continue
            cap, payout = "none", None
            for ip in o.get("interestPayments") or []:
                periods = [period_code(x.get("type")) or payout_code(x.get("type"))
                           for x in ip.get("periods") or [] if isinstance(x, dict)]
                if ip.get("method") == "CAPITALISATION":
                    codes = [c for c in periods if c in CAP_PER_YEAR and c != "none"]
                    if codes:
                        cap = max(codes, key=lambda c: CAP_PER_YEAR[c])
                else:
                    for x in ip.get("periods") or []:
                        pc = payout_code(x.get("type")) if isinstance(x, dict) else None
                        payout = payout or pc
            if o.get("rateType") == "FLOATING":
                conditions_o = [*conditions, "Плавающая ставка"]
            else:
                conditions_o = conditions
            grid: dict[int, dict] = {}
            for cu in o.get("currencies") or []:
                if not isinstance(cu, dict) or cu.get("currency") != "RUB":
                    continue
                for r in cu.get("rates") or []:
                    term = _days(_get(r, "minimumPeriod", "value")) or _days(_get(o, "duration", "minimum"))
                    hi, lo = _pct(r.get("maximumRate")), _pct(r.get("minimumRate"))
                    hi = hi if hi is not None else lo
                    lo = lo if lo is not None else hi
                    if term is None or hi is None:
                        continue
                    g = grid.setdefault(term, {"rate": hi, "rate_min": lo, "amin": [], "amax": []})
                    g["rate"] = max(g["rate"], hi)
                    g["rate_min"] = min(g["rate_min"], lo)
                    g["amin"].append(_amount(r.get("minimumAmount")) or _amount(cu.get("minimumPrimaryBalance")))
                    g["amax"].append(_amount(r.get("maximumAmount")) or _amount(cu.get("maximumBalance")))
            for term, g in grid.items():
                amin = [a for a in g["amin"] if a]
                amax = [a for a in g["amax"] if a]
                rec = _record(
                    "finuslugi", bank=bank, name=_str(p.get("name")), term_days=term, rate=g["rate"], url=url,
                    bank_names=[p.get("bankDisplayName"), p.get("bankFullName"), *legal],
                    license=bank_info.get("license"), logo=bank_info.get("logo_mob"),
                    rate_min=g["rate_min"], amount_min=min(amin) if amin else None,
                    amount_max=max(amax) if amax else None, capitalization=cap,
                    payout=payout if cap == "none" else None,
                    replenish=bool(o.get("replenishment")), withdraw=bool(o.get("partialWithdrawal")),
                    early_close=_FU_EARLY.get(o.get("earlyTermination")), online=True,
                    new_clients_only=new_clients, conditions=conditions_o,
                )
                if rec:
                    out.append(rec)
    return out


# ------------------------------------------------------------------ объединение
TERM_TOLERANCE = 3      # дней: соседние сроки одного вклада у разных источников (181 / 182)


def _term_clusters(recs: list[dict]) -> list[list[dict]]:
    """Записи одного вклада (банк + название) -> группы по сроку. Запись присоединяется к группе, если её
    срок отличается от срока группы не больше чем на TERM_TOLERANCE дней или лежит в диапазоне
    [term_days, _term_to] записи Банки.ру группы, и в группе нет записи того же источника с другим сроком."""
    clusters: list[list[dict]] = []
    for r in sorted(recs, key=lambda x: (x["term_days"], SOURCE_ORDER.index(x["_source"])
                                         if x["_source"] in SOURCE_ORDER else 9)):
        t = r["term_days"]
        for c in clusters:
            lo = min(x["term_days"] for x in c)
            hi = max(max(x["term_days"], x.get("_term_to") or 0) for x in c)
            near = abs(t - lo) <= TERM_TOLERANCE or lo <= t <= hi
            clash = any(x["_source"] == r["_source"] and x["term_days"] != t for x in c)
            if near and not clash:
                c.append(r)
                break
        else:
            clusters.append([r])
    return clusters


class _DSU:
    def __init__(self) -> None:
        self.p: dict[str, str] = {}

    def find(self, x: str) -> str:
        self.p.setdefault(x, x)
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.p[max(ra, rb)] = min(ra, rb)


def _bank_tokens(rec: dict) -> list[str]:
    toks = [f"n:{k}" for k in (bank_key(n) for n in rec.get("_bank_names") or [rec.get("bank")]) if k]
    if rec.get("_license"):
        toks.append(f"l:{rec['_license']}")
    if rec.get("_inn"):
        toks.append(f"i:{rec['_inn']}")
    return toks


def _first(recs: list[dict], field: str, order: tuple = FIELD_PRIORITY) -> Any:
    for src in order:
        for r in recs:
            if r["_source"] == src and r.get(field) is not None:
                return r[field]
    return None


def merge_deposits(records: Iterable[dict]) -> list[dict]:
    """Записи всех источников -> строки deposits.json (ключи FIELDS), отсортированные по банку,
    названию и сроку.

    Банк одного и того же кредитного учреждения определяется по лицензии, ИНН или нормализованному
    названию (bank_key) любой из записей — связи транзитивны. Дубль — тот же банк и name_key(вклада)
    и срок, отличающийся не больше чем на TERM_TOLERANCE дней (или попадающий в диапазон срока строки
    Банки.ру); term_days — по приоритету источников. Капитализация — по приоритету Банки.ру, Финуслуги,
    Сравни среди записей с номинальной ставкой; rate — номинальная ставка источника с наивысшим
    приоритетом (Банки.ру → Финуслуги → Сравни) среди записей с ТОЙ ЖЕ капитализацией (ставка Сравни без капитализации при итоговой капитализации ≠ none — эффективная:
    rate_kind "effective", в rate не входит; номинальная ставка Банки.ру/Финуслуг при другой капитализации —
    поле capitalization в элементе sources[], в rate тоже не входит); sources[] — по одной записи на источник;
    rate_mismatch — любая номинальная ставка источника (с итоговой или другой капитализацией) отличается
    от rate больше чем на 0,1 п.п. rate_min, amount_min, amount_max — той же (ведущей) записи (суммы,
    если у неё нет, — первое известное у остальных). Прочие условия (выплата, пополнение, снятие…) — первое
    известное значение по приоритету Банки.ру, Финуслуги, Сравни сначала среди записей с выбранной
    капитализацией, потом среди остальных. Группа без номинальной ставки (только Сравни
    с капитализацией) отбрасывается. Название банка, ИНН и логотип — единые для банка
    (приоритет Сравни, Банки.ру, Финуслуги). id — slug(банк)-slug(вклад)-term_days, уникальный.

    Финуслуги (вклады платформы) в кластеризацию по сроку не входят: запись прикрепляется к ближайшему кластеру прямых
    площадок (±TERM_TOLERANCE дней или диапазон Банки.ру) и склеивается с его строкой, только если её номинальная
    ставка — при той же капитализации и отличается от ставки прямой строки не больше MISMATCH; тогда Финуслуги —
    только ссылка в sources[] (ставка, суммы, условия и rate_mismatch строки — от прямых источников). Иначе —
    отдельная строка via = "finuslugi" с id «…-finuslugi» и sources[] только из Финуслуг.
    Строка, где Финуслуги — единственный источник номинальной ставки, тоже via = "finuslugi" (id без суффикса);
    у прочих строк via = None."""
    recs = [r for r in records or [] if isinstance(r, dict) and r.get("bank") and r.get("term_days")]
    dsu = _DSU()
    for r in recs:
        toks = _bank_tokens(r)
        for t in toks[1:]:
            dsu.union(toks[0], t)
        if toks:
            dsu.find(toks[0])
    bank_of = [dsu.find(_bank_tokens(r)[0]) if _bank_tokens(r) else f"x:{r['bank']}" for r in recs]

    # единые атрибуты банка
    bank_attr: dict[str, dict] = {}
    for root in set(bank_of):
        members = [r for r, b in zip(recs, bank_of) if b == root]
        bank_attr[root] = {
            "bank": _first(members, "bank", BANK_PRIORITY),
            "bank_inn": _first(members, "_inn", BANK_PRIORITY),
            "bank_logo": _first(members, "_logo", BANK_PRIORITY),
        }

    by_name: dict[tuple, list[dict]] = {}
    for r, b in zip(recs, bank_of):
        by_name.setdefault((b, name_key(r["name"])), []).append(r)
    # по сроку кластеризуются только прямые площадки (Банки.ру, Сравни); записи Финуслуг прикрепляются к ближайшему
    # кластеру (срок ±TERM_TOLERANCE или в диапазоне строки Банки.ру) и не разрывают склейку прямых
    groups: list[tuple[str, list[dict], list[list[dict]]]] = []   # (банк, прямой кластер, кластеры Финуслуг)
    for (b, _nk), recs_n in by_name.items():
        direct_cl = _term_clusters([r for r in recs_n if r["_source"] != "finuslugi"])
        attached: list[list[list[dict]]] = [[] for _ in direct_cl]
        loose: list[list[dict]] = []
        for fc in _term_clusters([r for r in recs_n if r["_source"] == "finuslugi"]):
            t = min(r["term_days"] for r in fc)
            best, dist = None, None
            for i, c in enumerate(direct_cl):
                lo = min(x["term_days"] for x in c)
                hi = max(max(x["term_days"], x.get("_term_to") or 0) for x in c)
                if abs(t - lo) <= TERM_TOLERANCE or lo <= t <= hi:
                    d = 0 if lo <= t <= hi else abs(t - lo)
                    if dist is None or d < dist:
                        best, dist = i, d
            if best is None:
                loose.append(fc)
            else:
                attached[best].append(fc)    # кластеры Финуслуг не сливаются: разные сроки — разные предложения
        groups += [(b, c, f) for c, f in zip(direct_cl, attached)] + [(b, [], [f]) for f in loose]

    def build(b: str, g: list[dict]) -> Optional[dict]:
        # капитализация строки — по приоритету источников среди записей с номинальной ставкой;
        # в rate и rate_mismatch идут только записи с той же капитализацией (иначе ставка одного
        # источника сложилась бы с капитализацией другого)
        cap = _first([r for r in g if r.get("rate") is not None and r.get("capitalization")], "capitalization")
        if cap not in CAP_PER_YEAR:
            return None
        ok = [r for r in g if r.get("rate") is not None and r.get("capitalization") == cap]
        prio = {src: i for i, src in enumerate(FIELD_PRIORITY)}
        # ставка строки — у записи источника с наивысшим приоритетом (Банки.ру → Финуслуги → Сравни) среди
        # номинальных записей с итоговой капитализацией; внутри одного источника — с большей ставкой
        lead = min(ok, key=lambda r: (prio.get(r["_source"], 9), -r["rate"]))
        rate = lead["rate"]
        rest = ok + [r for r in g if r not in ok]      # условия: сначала записи с выбранной капитализацией
        term = _first(ok, "term_days")
        best_by_src: dict[str, dict] = {}
        for r in sorted(g, key=lambda r: (r in ok, r is lead, r["sources"][0].get("rate") or 0)):
            for s0 in r["sources"]:
                e = dict(s0)
                if r not in ok:
                    if r["_source"] == "sravni":
                        e["rate_kind"] = "effective"  # ставка Сравни при другой капитализации — эффективная
                    elif r.get("rate") is not None and r.get("capitalization") in CAP_PER_YEAR:
                        e["capitalization"] = r["capitalization"]   # номинальная, но при своей капитализации
                best_by_src[e["id"]] = e              # последний = ведущая запись / совместимый с большей ставкой
        sources = [best_by_src[s0] for s0 in SOURCE_ORDER if s0 in best_by_src]
        # расхождение: любая совместимая номинальная ставка или номинальная ставка другой капитализации
        # отличается от rate больше чем на 0,1 п.п.
        # (по одной ставке на источник — несколько строк сетки одного источника расхождением не считаются)
        by_src: dict[str, float] = {}
        for r in ok:
            if r["_source"] != lead["_source"]:
                by_src[r["_source"]] = max(by_src.get(r["_source"], 0.0), r["rate"])
        others = list(by_src.values()) + [e["rate"] for e in sources
                                          if "capitalization" in e and e.get("rate") is not None]
        mismatch = any(abs(x - rate) > MISMATCH + 1e-9 for x in others)
        rate_min = lead.get("rate_min")
        amount_min = lead.get("amount_min") if lead.get("amount_min") is not None else _first(rest, "amount_min")
        amount_max = lead.get("amount_max") if lead.get("amount_max") is not None else _first(rest, "amount_max")
        name = _first(g, "name", ("banki", "finuslugi", "sravni"))

        def cond(field: str) -> Any:
            v = _first(ok, field)
            return v if v is not None else _first(g, field)

        row = {
            "id": "", **bank_attr[b], "name": name, "term_days": term,
            "rate": round(rate, 6), "rate_min": round(min(rate_min, rate), 6) if rate_min is not None else None,
            "amount_min": amount_min, "amount_max": amount_max,
            "capitalization": cap,
            "payout": cond("payout"),
            "replenish": cond("replenish"), "withdraw": cond("withdraw"),
            "early_close": cond("early_close"), "online": cond("online"),
            "new_clients_only": cond("new_clients_only"),
            "conditions": _uniq(c for src in FIELD_PRIORITY for r in g if r["_source"] == src
                                for c in r.get("conditions") or []),
            "sources": sources, "rate_mismatch": bool(mismatch),
        }
        return row

    rows = []
    for b, rest, fu_clusters in groups:
        # Финуслуги склеиваются с прямой строкой других площадок, только если их номинальная ставка — при той же
        # капитализации и отличается от ставки прямой строки не больше чем на MISMATCH; тогда они — только ссылка
        # в sources[] (ставка, суммы, условия, rate_mismatch — от прямых источников). Иначе — отдельная строка
        # via "finuslugi" на каждый свой кластер срока (вклад, оформляемый через платформу, со своими условиями)
        direct = build(b, rest) if rest else None
        if direct is None:                       # прямой строки нет: Финуслуги — единственный источник ставки
            fu = [r for fc in fu_clusters for r in fc]
            # каждый кластер Финуслуг — своя строка; записи прямых площадок без номинальной ставки (Сравни
            # с капитализацией) — ссылкой при каждой из них
            parts = [rest + list(fc) for fc in fu_clusters] or [rest]
            for part in parts:
                row = build(b, part)
                if row is not None:
                    lead_fu = bool(fu) and all(s0["id"] == "finuslugi" for s0 in row["sources"]
                                               if s0.get("rate_kind") != "effective")
                    row["via"] = "finuslugi" if lead_fu else None
                    row["_suffix"] = ""
                    rows.append(row)
            continue
        joined: list[dict] = []
        for fc in fu_clusters:
            join = [r for r in fc if r.get("rate") is not None and r.get("capitalization") == direct["capitalization"]
                    and abs(r["rate"] - direct["rate"]) <= MISMATCH + 1e-9]
            joined += join
            sep = [r for r in fc if r not in join]
            if sep:
                srow = build(b, sep)
                if srow is not None:
                    srow["via"], srow["_suffix"] = "finuslugi", "-finuslugi"
                    rows.append(srow)
        if joined:
            best = max(joined, key=lambda r: r["rate"])
            have = {s0["id"]: s0 for s0 in direct["sources"]}
            have["finuslugi"] = dict(best["sources"][0])
            direct["sources"] = [have[x] for x in SOURCE_ORDER if x in have]
        direct["via"], direct["_suffix"] = None, ""
        rows.append(direct)

    rows.sort(key=lambda r: (str(r["bank"]).lower(), str(r["name"]).lower(), r["term_days"], r["_suffix"]))
    seen: dict[str, int] = {}
    for r in rows:
        base = f"{slug(r['bank'])}-{slug(r['name'])}-{r['term_days']}{r['_suffix']}"
        n = seen.get(base, 0) + 1
        seen[base] = n
        r["id"] = base if n == 1 else f"{base}-{n}"
    return [{k: r[k] for k in FIELDS} for r in rows]


# ------------------------------------------------------------------ компактный формат deposits.json
PACK_FORMAT = 2
# колонки rows[] компактного файла; bank, name — индексы в banks[] и strings[]; id — null, если совпадает с
# default_id (slug(банк)-slug(вклад)-term_days); булевы — 1/0/null; conditions — индексы в strings[];
# sources — [[индекс источника, индекс URL в strings[], ставка, пометка?]], URL — путь от хоста источника
# (полный, если хост другой); пометка — "effective" (rate_kind) или капитализация источника (поле capitalization)
PACK_FIELDS = ["id", "bank", "name", "term_days", "rate", "rate_min", "amount_min", "amount_max", "capitalization",
               "payout", "replenish", "withdraw", "early_close", "online", "new_clients_only", "conditions",
               "sources", "rate_mismatch", "via"]
_BOOL_FIELDS = {"replenish", "withdraw", "online", "new_clients_only", "rate_mismatch"}


def default_id(bank: Any, name: Any, term_days: Any) -> str:
    """id строки без суффикса уникальности: slug(банк)-slug(вклад)-term_days (как в merge_deposits)."""
    return f"{slug(bank)}-{slug(name)}-{term_days}"


def _origin(url: Any) -> str:
    m = re.match(r"^(https?://[^/]+)", str(url or ""))
    return m.group(1) if m else ""


def pack_deposits(payload: dict) -> dict:
    """{updated?, region, sources, data: [строки FIELDS]} -> компактный файл (format = PACK_FORMAT):
    banks — [{name, inn, logo}] (logo — путь к локальному файлу относительно web/ или null), strings — словарь
    повторяющихся строк (названия вкладов, условия, пути ссылок), fields — PACK_FIELDS, rows — массивы значений.
    Обратное — unpack_deposits (без потерь)."""
    sources = list(payload.get("sources") or [])
    src_idx = {s.get("id"): i for i, s in enumerate(sources)}
    hosts = [_origin(s.get("url")) for s in sources]
    banks: list[dict] = []
    bank_idx: dict[tuple, int] = {}
    strings: list[str] = []
    str_idx: dict[str, int] = {}

    def sid(s: str) -> int:
        if s not in str_idx:
            str_idx[s] = len(strings)
            strings.append(s)
        return str_idx[s]

    rows = []
    for r in payload.get("data") or []:
        bk = (r.get("bank"), r.get("bank_inn"), r.get("bank_logo"))
        if bk not in bank_idx:
            bank_idx[bk] = len(banks)
            banks.append({"name": bk[0], "inn": bk[1], "logo": bk[2]})
        packed_src = []
        for s in r.get("sources") or []:
            i = src_idx.get(s.get("id"))
            if i is None:            # источник вне списка sources[] файла — добавляем
                i = src_idx[s.get("id")] = len(sources)
                sources.append({"id": s.get("id")})
                hosts.append("")
            url = str(s.get("url") or "")
            h = hosts[i]
            if h and url.startswith(h + "/"):
                url = url[len(h):]
            e: list = [i, sid(url), s.get("rate")]
            if s.get("rate_kind") == "effective":
                e.append("effective")
            elif s.get("capitalization"):
                e.append(s["capitalization"])
            packed_src.append(e)
        row = []
        for f in PACK_FIELDS:
            v = r.get(f)
            if f == "id":
                v = None if v == default_id(r.get("bank"), r.get("name"), r.get("term_days")) else v
            elif f == "bank":
                v = bank_idx[bk]
            elif f == "name":
                v = sid(str(v or ""))
            elif f == "conditions":
                v = [sid(c) for c in v or []]
            elif f == "sources":
                v = packed_src
            elif f in _BOOL_FIELDS:
                v = None if v is None else int(bool(v))
            row.append(v)
        rows.append(row)
    out = {"format": PACK_FORMAT}
    if "updated" in payload:
        out["updated"] = payload["updated"]
    out.update({"region": payload.get("region"), "sources": sources, "banks": banks, "strings": strings,
                "fields": PACK_FIELDS, "rows": rows})
    return out


def unpack_deposits(obj: Any) -> dict:
    """Компактный файл (pack_deposits) -> {updated, region, sources, data: [строки FIELDS]}; файл старого
    формата (уже с data) возвращается как есть (переходный период). Не словарь -> {}.
    Повреждённый компактный файл (индекс вне границ, в т. ч. отрицательный; неверная структура) — ValueError."""
    if not isinstance(obj, dict):
        return {}
    if "rows" not in obj:
        return obj
    sources = obj.get("sources") or []
    banks = obj.get("banks") or []
    strings = obj.get("strings") or []
    fields = obj.get("fields") or PACK_FIELDS
    if not all(isinstance(x, list) for x in (sources, banks, strings, fields, obj.get("rows") or [])):
        raise ValueError("deposits.json: неверная структура компактного формата")
    hosts = [_origin(s.get("url")) if isinstance(s, dict) else "" for s in sources]

    def at(seq: list, i: Any, what: str) -> Any:
        if isinstance(i, bool) or not isinstance(i, int) or not 0 <= i < len(seq):
            raise ValueError(f"deposits.json: индекс {what} вне границ: {i!r}")
        return seq[i]

    data = []
    for row in obj.get("rows") or []:
        if not isinstance(row, list) or len(row) != len(fields):
            raise ValueError("deposits.json: строка rows не совпадает с fields")
        v = dict(zip(fields, row))
        b = at(banks, v.get("bank"), "banks")
        if not isinstance(b, dict):
            raise ValueError("deposits.json: запись banks — не объект")
        name = at(strings, v.get("name"), "strings")
        srcs = []
        for e in v.get("sources") or []:
            if not isinstance(e, list) or len(e) < 3:
                raise ValueError("deposits.json: неверный элемент sources строки")
            i, u, rate = e[0], e[1], e[2]
            src = at(sources, i, "sources")
            url = at(strings, u, "strings")
            if url and not re.match(r"^https?://", url):
                url = hosts[i] + url
            s = {"id": src.get("id") if isinstance(src, dict) else None, "url": url, "rate": rate}
            if len(e) > 3 and e[3]:
                if e[3] == "effective":
                    s["rate_kind"] = "effective"
                else:
                    s["capitalization"] = e[3]
            srcs.append(s)
        r = {
            "id": v.get("id") or default_id(b.get("name"), name, v.get("term_days")),
            "bank": b.get("name"), "bank_inn": b.get("inn"), "bank_logo": b.get("logo"), "name": name,
        }
        for f in FIELDS:
            if f in r:
                continue
            x = v.get(f)
            if f == "conditions":
                x = [at(strings, c, "strings") for c in x or []]
            elif f == "sources":
                x = srcs
            elif f in _BOOL_FIELDS:
                x = None if x is None else bool(x)
            r[f] = x
        data.append({k: r[k] for k in FIELDS})
    return {"updated": obj.get("updated"), "region": obj.get("region"), "sources": sources, "data": data}
