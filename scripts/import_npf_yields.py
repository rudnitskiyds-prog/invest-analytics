"""Импорт «доходность и активы по НПФ по годам» из присланного xlsx в public/data/npf/yields.json.

    python -m scripts.import_npf_yields "<xlsx>" [--out public/data/npf] [--built YYYY-MM-DD]

Листы — годы ('2025'…'2013'), строка 2 — заголовки, с 3-й — фонды. Колонки сопоставляются по СМЫСЛУ заголовка, а не по
номеру. Деньги: тыс. руб. → рубли; доходность — % годовых; отсутствующее — null. Фонды сопоставляются с 33 фондами
meta.json (нормализация названия + ручной словарь ALIASES); остальные — отдельные записи matched:false, id `x-<slug>`.
Исходный xlsx в репозиторий не кладём. Вывод детерминирован. Формат — web/CONTRACT.md, «Пенсионная индустрия».
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import math
import os
import re
import sys
import tempfile
from decimal import Decimal
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "data" / "npf"
MAX_FILE = 3_000_000
SOURCE = "Банк России, данные по годам"
YIELD_MIN, YIELD_MAX = -100.0, 200.0

# порядок = порядок ключей в rows; подписи — для UI (kind: 0 резервы, 1 накопления, null — весь фонд)
METRICS = {
    "assets": {"label": "Активы фонда", "unit": "₽", "kind": None},
    "reserves": {"label": "Пенсионные резервы", "unit": "₽", "kind": 0},
    "y_res_net": {"label": "Доходность размещения пенсионных резервов за вычетом вознаграждения", "unit": "% годовых", "kind": 0},
    "y_res_gross": {"label": "Доходность размещения пенсионных резервов до вознаграждения", "unit": "% годовых", "kind": 0},
    "y_res_calc": {"label": "Результат размещения резервов по средней расчётной ставке", "unit": "% годовых", "kind": 0},
    "accum": {"label": "Пенсионные накопления", "unit": "₽", "kind": 1},
    "y_acc_net": {"label": "Доходность инвестирования пенсионных накоплений за вычетом вознаграждения", "unit": "% годовых", "kind": 1},
    "y_acc_gross": {"label": "Доходность инвестирования пенсионных накоплений до вознаграждения", "unit": "% годовых", "kind": 1},
    "y_acc_accounts": {"label": "Доходность накоплений на счетах застрахованных лиц", "unit": "% годовых", "kind": 1},
}
MONEY = {"assets", "reserves", "accum"}
# доходность → сумма, к которой она относится (без суммы доходность не имеет смысла: в отчётности там 0 или «-»)
BASE = {"y_res_net": "reserves", "y_res_gross": "reserves", "y_res_calc": "reserves",
        "y_acc_net": "accum", "y_acc_gross": "accum", "y_acc_accounts": "accum"}

# Ручной словарь: нормализованный ключ названия → id фонда из meta.json (то, что нормализация сама не склеила).
ALIASES = {
    "ренессанс накопления": "ren",     # в meta — «Ренессанс Сбережения»; считаем тем же фондом (проверить у владельца)
    "социум": "ingosstrakh",           # в meta — «Ингосстрах» / «Социум»
    "гефест": "psb",                   # meta.json у psb: исторические отчёты содержат название «Гефест»
}
# Предшественники (id → [id, …]): ряд фонда в UI склеивается с рядом предшественника (web/lib/npf.js). ПУСТО намеренно:
# кандидаты на слияние (Внешэкономфонд→ВЭФ.Жизнь, Ренессанс пенсии→Пенсионные решения, Нефтегарант→Эволюция,
# Сафмар→Достойное будущее и др.) заполняет владелец после подтверждения. Ключи/значения — id из yields.json (в т.ч. «x-…»).
# Годы предшественника и фонда не должны пересекаться. Пока словарь пуст, поля `prev` в yields.json нет.
PREDECESSORS: dict[str, list[str]] = {}
# Нулевая доходность при ненулевой сумме — заглушка «0» источника, а не результат: пишем null (+WARN).
ZERO_STUB = {"y_res_net", "y_res_calc"}
# Строки, которые в листе дублируют фонд другим юрлицом и в ряд фонда не входят: (год, название после _clean).
# 2013: два «Корабел»; ряд НПФ «Корабел» непрерывен по активам с 2014 (265 584 → 291 618), НО «Корабел» (148 604) — другая организация.
DROP_ROWS = {(2013, 'Некоммерческая организация Негосударственный пенсионный фонд "Корабел"')}
TRANSLIT = dict(zip("абвгдежзийклмнопрстуфхцчшщъыьэюя", ["a", "b", "v", "g", "d", "e", "zh", "z", "i", "i", "k", "l", "m", "n", "o",
               "p", "r", "s", "t", "u", "f", "h", "c", "ch", "sh", "sch", "", "y", "", "e", "yu", "ya"]))
EMPTY = {"", "-", "–", "—", "н/д", "нд", "n/a", "x", "х"}


def _clean(raw: str) -> str:
    """Название без сносок (цифры/звёздочки на конце), переносов с дефисом и лишних пробелов."""
    s = re.sub(r"\s+", " ", str(raw).replace("\xa0", " ")).strip()
    s = re.sub(r"(?<=\w)-\s+(?=\w)", "", s)                 # «Негосударствен- ный» → «Негосударственный»
    s = re.sub(r"(?<=[^\d\s,])[\d,\s*]+$", "", s) if re.search(r"[^\d\s,*]", s) else s   # сноски в конце
    return s.strip()


LATIN = dict(zip("pacexykmhtb", "расехукмнтв"))     # латинские двойники в кириллических словах («ГАPАНТ»)
LEGAL_RE = re.compile(r"(?:ао|оао|зао|но|нпф|мнпф|негосударств\w*|пенсионн(?:ый|ой|ий|й)|фонд|акционерн\w*|общест\w*|закрыто\w*|"
                      r"открыто\w*|некоммерч\w*|организация|региональный|межрегиональный)")


def norm_key(raw: str) -> str:
    """Ключ фонда: регистр, кавычки, правовая форма/«НПФ»/сноски убраны, остаётся «ядро» названия."""
    s = _clean(raw).lower().replace("ё", "е")
    s = s.replace("негосударствен-ный", "негосударственный")
    s = s.replace("негосударственный сберегательный пенсионный фонд", "нсберегательный")   # это ядро, а не форма (≠ «Сберегательный»)
    s = re.sub(r"[«»\"“”„'`()]", " ", s)
    s = re.sub(r"[-–—]", " ", s)                              # «ханты-мансийский» = «ханты мансийский»
    toks = []
    for t in re.split(r"[^\w.]+", s):
        if t and re.search("[а-я]", t):
            t = "".join(LATIN.get(c, c) for c in t)
        if t and not LEGAL_RE.fullmatch(t):
            toks.append(t)
    return " ".join(toks) or s.strip()


def display_name(raw: str) -> str:
    """«НПФ «Ядро»» для фондов вне meta: правовая форма и кавычки источника убраны."""
    s = re.sub(r"\((?:[^()]*(?:общество|организация|АО))\)", " ", _clean(raw), flags=re.I)
    toks = [t for t in re.sub(r"[«»\"“”„]", " ", s).split() if t]
    while toks and LEGAL_RE.fullmatch(toks[0].lower()):
        toks.pop(0)
    return f"НПФ «{' '.join(toks)}»" if toks else _clean(raw)


def slug(key: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", "".join(TRANSLIT.get(c, c) for c in key)).strip("-") or "fund"


def classify(header) -> str | None:
    """Колонка листа → ключ метрики по смыслу заголовка (None — не наша колонка)."""
    h = re.sub(r"\s+", " ", str(header or "").replace("\xa0", " ")).lower().replace("ё", "е")
    if not h:
        return None
    if h.startswith("активы") or h.startswith("акьтвы"):
        return "assets"
    if "тыс" in h and h.startswith("пенсионные резервы"):
        return "reserves"
    if "тыс" in h and h.startswith("пенсионные накопления"):
        return "accum"
    if h.startswith("результат размещения"):
        return "y_res_calc"
    if h.startswith("доходность размещения"):
        return "y_res_gross" if "до выплаты" in h else "y_res_net"       # у 2013–2016 одна доходность → net (см. CONTRACT)
    if h.startswith("доходность инвестирования"):
        if "счетах застрахованных" in h:
            return "y_acc_accounts"
        return "y_acc_gross" if "до выплаты" in h else "y_acc_net"
    return None


def num(v, where: str, warn) -> float | None:
    """Ячейка → число; пусто/«-» → None; текст вместо числа → None + предупреждение."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    s = str(v).strip().replace("\xa0", "").replace(" ", "").replace(",", ".")
    if s.lower() in EMPTY:
        return None
    try:
        x = float(s)
    except ValueError:
        warn(f"{where}: нечисловое значение {v!r} → null")
        return None
    return x if math.isfinite(x) else None


def _rub(x: float) -> float | int:
    r = float((Decimal(repr(x)) * 1000).quantize(Decimal("0.01")))
    return int(r) if r == int(r) else r


def read_sheets(xlsx: Path, warn) -> dict[int, list[tuple[str, dict]]]:
    """{год: [(исходное название, {метрика: число|None})]}. Итоги, сноски и пустые строки пропускаются."""
    import openpyxl
    wb = openpyxl.load_workbook(xlsx, data_only=True, read_only=True)
    out = {}
    for ws in wb.worksheets:
        if not re.fullmatch(r"\d{4}", ws.title.strip()):
            warn(f"лист {ws.title!r}: не год — пропущен")
            continue
        year = int(ws.title)
        rows = list(ws.iter_rows(values_only=True))
        if len(rows) < 3:
            warn(f"{year}: лист пуст")
            continue
        cols = {}
        for j, h in enumerate(rows[1][1:], 1):
            k = classify(h)
            if k:
                if k in cols.values():
                    raise ValueError(f"{year}: метрика {k} встречается в двух колонках")
                cols[j] = k
        if not any(k in cols.values() for k in ("assets", "reserves", "accum")):
            raise ValueError(f"{year}: не найдены колонки с суммами")
        res = []
        for n, r in enumerate(rows[2:], 3):
            name = r[0]
            if not isinstance(name, str) or not name.strip():
                continue
            low = name.strip().lower()
            if re.match(r"(итого|всего|примечани|источник|\*|\d)", low) or "итого" in low or "всего по" in low:
                if any(c is not None for c in r[1:]):
                    warn(f"{year}, строка {n}: итоговая/служебная строка {name[:40]!r} пропущена")
                continue
            vals = {k: num(r[j] if j < len(r) else None, f"{year}, {name[:30]!r}, {k}", warn) for j, k in cols.items()}
            if all(v is None for v in vals.values()):
                warn(f"{year}: {display_name(name)!r} — в строке нет данных, пропущена")
                continue
            res.append((name, vals))
        out[year] = res
    return out


def _check_row(year, fid, r, warn):
    for k, v in r.items():
        if v is None:
            continue
        if k in MONEY:
            if v < 0:
                raise ValueError(f"{year} {fid}: {k} < 0 ({v})")
        elif not YIELD_MIN <= v <= YIELD_MAX:
            raise ValueError(f"{year} {fid}: {k}={v} вне диапазона {YIELD_MIN}…{YIELD_MAX} %")
    a, rs, ac = r.get("assets"), r.get("reserves"), r.get("accum")
    if a is not None and (rs or 0) + (ac or 0) > a * 1.02 + 1:
        warn(f"{year} {fid}: резервы+накопления ({(rs or 0) + (ac or 0):.0f}) > активов ({a:.0f})")
    for p in ("res", "acc"):
        g, n = r.get(f"y_{p}_gross"), r.get(f"y_{p}_net")
        if g is not None and n is not None and n > g + 0.5:
            warn(f"{year} {fid}: доходность за вычетом ({n}) выше доходности до вознаграждения ({g})")
    for k, v in r.items():
        if k not in MONEY and v is not None and abs(v) > 50:
            warn(f"{year} {fid}: подозрительная доходность {k}={v} %")


def _is_ao(raw: str) -> bool:
    return bool(re.search(r"(?<!\w)(?:ао|оао|зао)(?!\w)|акционерное общество", _clean(raw).lower()))


def _year_keys(year: int, raws: list[str], warn) -> dict[str, str]:
    """Ключ фонда для каждой строки листа. До 2018 в листе бывают два юрлица с одним «ядром» названия (АО и
    НО/старый НПФ): АО сохраняет ключ, остальное получает суффикс «не ао» и становится отдельной записью."""
    groups: dict[str, list[str]] = {}
    for r in raws:
        groups.setdefault(norm_key(r), []).append(r)
    out = {}
    for k, rs in groups.items():
        non_ao = [r for r in rs if not _is_ao(r)]
        if len(rs) > 1 and len(non_ao) == len(rs) - 1:
            for r in rs:
                out[r] = k if _is_ao(r) else k + " не ао"
            warn(f"{year}: два юрлица «{k}» — не-АО записано отдельно: {_clean(non_ao[0])[:60]!r}")
        else:
            for r in rs:
                out[r] = k          # дубль без однозначного разрешения → ошибка «дубль фонда» ниже
    return out


def build(xlsx: Path, meta_path: Path | None = None, warn=None, built: str | None = None) -> dict:
    warn = warn or (lambda m: print("WARN:", m, file=sys.stderr))
    meta = json.loads((meta_path or OUT_DIR / "meta.json").read_text(encoding="utf-8"))
    by_key = {norm_key(f["name"]): f["id"] for f in meta["funds"]}
    if len(by_key) != len(meta["funds"]):
        raise ValueError("в meta.json названия фондов нормализуются в одинаковый ключ")
    ids = {f["id"]: f["name"] for f in meta["funds"]}
    for k, i in ALIASES.items():
        if i not in ids:
            raise ValueError(f"ALIASES: {k!r} → неизвестный id {i!r}")
    by_key.update(ALIASES)
    sheets = read_sheets(xlsx, warn)
    if not sheets:
        raise ValueError("в файле нет листов-годов")
    funds: dict[str, dict] = {}
    for year in sorted(sheets):
        keys = _year_keys(year, [r for r, _ in sheets[year] if (year, _clean(r)) not in DROP_ROWS], warn)
        cnt: dict[str, int] = {}
        for k in keys.values():
            cnt[by_key.get(k)] = cnt.get(by_key.get(k), 0) + 1
        for raw, vals in sheets[year]:
            if (year, _clean(raw)) in DROP_ROWS:
                warn(f"{year}: строка {_clean(raw)!r} исключена (DROP_ROWS)")
                continue
            key = keys[raw]
            fid = by_key.get(key)
            if fid and cnt[fid] > 1 and key in ALIASES:      # и алиас, и основное название в один год — не сливаем
                warn(f"{year}: «{key}» и название фонда {fid} в одном году — алиас не применён, отдельная запись")
                fid = None
            matched = fid is not None
            if not matched:
                fid = "x-" + slug(key)
            f = funds.setdefault(fid, {"id": fid, "name": ids.get(fid) or display_name(raw), "matched": matched, "rows": {}, "_n": {}})
            if str(year) in f["rows"]:
                raise ValueError(f"{year}: дубль фонда {fid} ({raw!r})")
            row = {}
            for k in METRICS:
                v = vals.get(k)
                if k in BASE and vals.get(BASE[k]) in (None, 0):
                    if v:                                   # доходность без суммы (напр. 9.86 при накоплениях 0) — шум отчёта
                        warn(f"{year} {fid}: {k}={v} при пустой/нулевой сумме {BASE[k]} → null")
                    v = None
                if k in ("reserves", "accum") and v == 0:
                    v = None
                if v == 0 and k in ZERO_STUB:
                    warn(f"{year} {fid}: {k}=0.0 — заглушка источника (активы {vals.get('assets')}, резервы {vals.get('reserves')}) → null")
                    v = None
                if v is not None and k not in MONEY and not YIELD_MIN <= v <= YIELD_MAX:
                    warn(f"{year} {fid}: {k}={v} вне диапазона {YIELD_MIN}…{YIELD_MAX} % (ошибка источника) → null")
                    v = None
                row[k] = None if v is None else (_rub(v) if k in MONEY else round(v, 4))
            for k, v in vals.items():
                if k in MONEY and v is not None and v < 0:
                    raise ValueError(f"{year} {fid}: {k} < 0")
            _check_row(year, fid, {k: (vals[k] if k in MONEY or row[k] is not None else None) for k in vals} | {k: row[k] for k in row if k not in MONEY}, warn)
            if all(v is None for v in row.values()):
                continue
            f["rows"][str(year)] = row
            f["_n"][year] = raw
    # имя несопоставленного фонда — по самому свежему году
    for f in funds.values():
        if not f["matched"]:
            f["name"] = display_name(f["_n"][max(f["_n"])]) + (" (не АО)" if f["id"].endswith("-ne-ao") else "")
        del f["_n"]
    order = {i: n for n, i in enumerate(ids)}
    for fid, pl in PREDECESSORS.items():
        if fid not in funds:
            raise ValueError(f"PREDECESSORS: неизвестный фонд {fid!r}")
        for p in pl:
            if p not in funds or p == fid:
                raise ValueError(f"PREDECESSORS: {fid} → неизвестный/совпадающий предшественник {p!r}")
            if set(funds[fid]["rows"]) & set(funds[p]["rows"]):
                warn(f"PREDECESSORS: {fid} и {p} пересекаются по годам — пересечённые годы берутся у {fid}")
        funds[fid]["prev"] = list(pl)
    lst = sorted(funds.values(), key=lambda f: (0, order[f["id"]]) if f["matched"] else (1, f["id"]))
    years = sorted({int(y) for f in lst for y in f["rows"]})
    out = {"built": built or datetime.date.today().isoformat(), "source": SOURCE, "years": list(range(years[0], years[-1] + 1)),
           "metrics": METRICS, "funds": lst}
    validate(out)
    _suspicious_jumps(out, warn)
    return out


def _suspicious_jumps(y: dict, warn) -> None:
    for f in y["funds"]:
        prev = None
        for yr in sorted(f["rows"], key=int):
            a = f["rows"][yr]["assets"]
            if prev and a and prev[1] and not (0.2 <= a / prev[1] <= 5) and int(yr) == prev[0] + 1:
                warn(f"{yr} {f['id']}: активы изменились в {a / prev[1]:.2f} раза за год")
            prev = (int(yr), a)


def validate(y: dict) -> None:
    for k in ("built", "source", "years", "metrics", "funds"):
        if k not in y:
            raise ValueError(f"yields: нет ключа {k}")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", y["built"]):
        raise ValueError("yields.built: ожидалась дата YYYY-MM-DD")
    if y["years"] != list(range(y["years"][0], y["years"][-1] + 1)):
        raise ValueError("yields.years: годы должны идти подряд")
    if list(y["metrics"]) != list(METRICS):
        raise ValueError("yields.metrics: набор метрик не совпадает")
    seen = set()
    for f in y["funds"]:
        if f["id"] in seen:
            raise ValueError(f"yields: дубль фонда {f['id']}")
        seen.add(f["id"])
        if bool(f["matched"]) == f["id"].startswith("x-"):
            raise ValueError(f"{f['id']}: matched не согласован с id")
        for yr, r in f["rows"].items():
            if int(yr) not in y["years"]:
                raise ValueError(f"{f['id']}: год {yr} вне years")
            if list(r) != list(METRICS):
                raise ValueError(f"{f['id']} {yr}: набор метрик строки не совпадает")
            for k, v in r.items():
                if v is None:
                    continue
                if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                    raise ValueError(f"{f['id']} {yr} {k}: ожидалось число, получено {v!r}")
                if k in MONEY and v < 0:
                    raise ValueError(f"{f['id']} {yr} {k}: отрицательная сумма")
                if k not in MONEY and not YIELD_MIN <= v <= YIELD_MAX:
                    raise ValueError(f"{f['id']} {yr} {k}={v}: вне диапазона {YIELD_MIN}…{YIELD_MAX} %")


def dumps(o) -> str:
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"))


def write(y: dict, out: Path = OUT_DIR) -> dict:
    """Пишет yields.json и раздел `yields` в manifest.json (остальное содержимое manifest не трогает)."""
    validate(y)
    man_p = out / "manifest.json"
    if not man_p.is_file():
        raise ValueError(f"{out}: нет manifest.json — сначала scripts.import_npf")
    old = out / "yields.json"
    if old.is_file():                    # данные те же → built не меняем (детерминизм повторного запуска)
        prev = json.loads(old.read_text(encoding="utf-8"))
        if {**prev, "built": y["built"]} == y:
            y = {**y, "built": prev["built"]}
    data = dumps(y).encode()
    if len(data) > MAX_FILE:
        raise ValueError(f"yields.json: {len(data)} байт больше лимита {MAX_FILE}")
    man = json.loads(man_p.read_text(encoding="utf-8"))
    man["yields"] = {"name": "yields.json", "built": y["built"], "bytes": len(data), "records": len(y["funds"]),
                     "sha256": hashlib.sha256(data).hexdigest()}
    tmp = Path(tempfile.mkdtemp(prefix=".npf-tmp-", dir=out.parent))
    try:
        (tmp / "yields.json").write_bytes(data)
        (tmp / "manifest.json").write_bytes(dumps(man).encode())
        os.replace(tmp / "yields.json", old)
        os.replace(tmp / "manifest.json", man_p)         # manifest последним
    finally:
        for p in tmp.iterdir():
            p.unlink()
        tmp.rmdir()
    return man["yields"]


def summary(y: dict) -> str:
    m = [f for f in y["funds"] if f["matched"]]
    lines = [f"фондов {len(y['funds'])}, сопоставлено с meta {len(m)}/33, несопоставлено {len(y['funds']) - len(m)}"]
    lines += [f"  x: {f['id']} — {f['name']} ({min(f['rows'])}–{max(f['rows'])}, лет {len(f['rows'])})" for f in y["funds"] if not f["matched"]]
    lines += [f"  нет данных вообще: {f['id']}" for f in m if not f["rows"]]
    return "\n".join(lines)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("xlsx", type=Path)
    ap.add_argument("--out", type=Path, default=OUT_DIR)
    ap.add_argument("--built")
    a = ap.parse_args(argv)
    y = build(a.xlsx, a.out / "meta.json", built=a.built)
    info = write(y, a.out)
    print(summary(y))
    print(f"yields.json {info['bytes']} Б, {info['records']} фондов, годы {y['years'][0]}–{y['years'][-1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
