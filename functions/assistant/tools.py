"""Инструменты ассистента: модель сама запрашивает строки из таблиц платформы (kb/db.json, собирается из public/data
при выкладке). Чистые функции без сети."""
import json
from pathlib import Path

MAX_ROWS = 15
OPS = ("=", "!=", ">", ">=", "<", "<=", "contains")


def load_db() -> dict:
    p = Path(__file__).with_name("kb") / "db.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {}


def catalog(db: dict) -> str:
    """Список таблиц для системного промпта: имя, что внутри, столбцы, число строк."""
    return "\n".join(f"- {k} ({len(t['rows'])} строк): {t['title']}. Столбцы: {', '.join(t['cols'])}" for k, t in db.items())


def tool_specs(db: dict) -> list:
    names = list(db)
    return [
        {"function": {
            "name": "query_table",
            "description": "Выбрать строки из таблицы данных платформы: найти самый дешёвый/доходный/крупный, топ-N, значения по тикеру или названию, "
                           "отфильтровать по условию. Сначала выбери таблицу из каталога в инструкции.",
            "parameters": {"type": "object", "properties": {
                "table": {"type": "string", "enum": names, "description": "Имя таблицы из каталога."},
                "contains": {"type": "string", "description": "Слово или тикер, которое должно встречаться в строке (например SBER, Сбербанк, ВТБ). Необязательно."},
                "filter_column": {"type": "string", "description": "Столбец для условия (из списка столбцов таблицы). Необязательно."},
                "filter_op": {"type": "string", "enum": list(OPS), "description": "Сравнение для filter_column."},
                "filter_value": {"type": "string", "description": "Значение для сравнения (число или текст)."},
                "filter2_column": {"type": "string", "description": "Второе условие (все условия применяются вместе): столбец. Необязательно."},
                "filter2_op": {"type": "string", "enum": list(OPS), "description": "Сравнение для filter2_column."},
                "filter2_value": {"type": "string", "description": "Значение для filter2_column."},
                "sort_by": {"type": "string", "description": "Столбец сортировки (из списка столбцов). Пустые значения всегда в конце."},
                "order": {"type": "string", "enum": ["asc", "desc"], "description": "asc — от меньшего (самая низкая комиссия), desc — от большего (самая высокая доходность)."},
                "limit": {"type": "integer", "minimum": 1, "maximum": MAX_ROWS, "description": f"Сколько строк вернуть, до {MAX_ROWS}. По умолчанию 10."},
            }, "required": ["table"]},
        }},
    ]


def _num(v):
    try:
        return float(str(v).replace(",", ".").replace(" ", ""))
    except ValueError:
        return None


def _match(cell, op, value) -> bool:
    if cell is None:
        return False
    if op == "contains":
        return str(value).lower() in str(cell).lower()
    a, b = _num(cell), _num(value)
    if a is not None and b is not None:
        return {"=": a == b, "!=": a != b, ">": a > b, ">=": a >= b, "<": a < b, "<=": a <= b}[op]
    a, b = str(cell).lower(), str(value).lower()  # текст и даты ISO сравниваются как строки
    return {"=": a == b, "!=": a != b, ">": a > b, ">=": a >= b, "<": a < b, "<=": a <= b}[op]


def run_tool(db: dict, name: str, args) -> str:
    """-> текст-результат для модели (таблица «|»); любые ошибки — текстом, чтобы модель могла поправить вызов, а функция не падала."""
    try:
        return _run_tool(db, name, args)
    except Exception as e:  # аргументы пишет модель: любой мусор не должен ронять handler
        return f"Ошибка при выполнении запроса ({type(e).__name__}). Проверь аргументы."


def _run_tool(db: dict, name: str, args) -> str:
    if name != "query_table" or not isinstance(args, dict):
        return "Ошибка: неизвестный инструмент."
    tname = args.get("table")
    t = db.get(tname) if isinstance(tname, str) else None
    if not t:
        return f"Ошибка: нет таблицы {args.get('table')!r}. Доступные: {', '.join(db)}."
    cols, rows = t["cols"], t["rows"]
    if args.get("contains"):
        w = str(args["contains"]).lower()
        rows = [r for r in rows if any(w in str(c).lower() for c in r if c is not None)]
    for pre in ("filter", "filter2"):
        fc = args.get(f"{pre}_column")
        if not fc:
            continue
        if fc not in cols:
            return f"Ошибка: нет столбца {fc!r}. Столбцы: {', '.join(cols)}."
        op = args.get(f"{pre}_op") or "="
        val = args.get(f"{pre}_value")
        if op not in OPS or val in (None, ""):
            return f"Ошибка: нужны {pre}_op из {', '.join(OPS)} и {pre}_value."
        i = cols.index(fc)
        rows = [r for r in rows if _match(r[i], op, val)]
    sc = args.get("sort_by")
    if sc:
        if sc not in cols:
            return f"Ошибка: нет столбца {sc!r}. Столбцы: {', '.join(cols)}."
        i, desc = cols.index(sc), args.get("order") == "desc"
        have = [r for r in rows if r[i] is not None]
        key = (lambda r: _num(r[i]) if _num(r[i]) is not None else float("-inf")) if any(_num(r[i]) is not None for r in have) else (lambda r: str(r[i]))
        rows = sorted(have, key=key, reverse=desc) + [r for r in rows if r[i] is None]
    try:
        limit = max(1, min(int(args.get("limit") or 10), MAX_ROWS))
    except (TypeError, ValueError, OverflowError):
        limit = 10
    out = rows[:limit]
    head = f"{args['table']}: найдено {len(rows)}, показано {len(out)}\n" + "|".join(cols)
    return head + "\n" + "\n".join("|".join("" if c is None else str(c) for c in r) for r in out)
