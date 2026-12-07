"""Категории фондов («объект инвестирования») из выгрузки рэнкинга ПИФ → public/data/fund_categories.json.

Запуск: python -m scripts.fund_categories путь/к/rankinglist-excel.xlsx
Фонд сопоставляется с витриной Банка России по названию (в выгрузке нет ISIN).
"""

import json
import re
import sys
from pathlib import Path

import openpyxl

DATA = Path(__file__).resolve().parents[1] / "public" / "data"
LABELS = {"Денежный": "Денежный рынок", "Смешанный": "Смешанные"}


def norm(name: str) -> str:
    return re.sub(r"[^a-zа-я0-9]+", "", name.lower().replace("ё", "е"))


def match(rows, cbr_funds) -> dict:
    """rows — пары (название, категория); возвращает {ISIN: категория}. Спорные названия пропускаются."""
    cats: dict[str, set] = {}
    for name, cat in rows:
        cats.setdefault(norm(name), set()).add(LABELS.get(cat, cat))
    def key(f):
        quoted = re.search(r'[«"](.*)[»"]', f["name"])
        return norm(quoted.group(1) if quoted else f["name"])

    uks: dict[str, set] = {}
    for f in cbr_funds:
        uks.setdefault(key(f), set()).add(f.get("uk"))
    out = {}
    for f in cbr_funds:
        found = cats.get(key(f), set())
        if f.get("isin") and len(found) == 1 and len(uks[key(f)]) == 1:
            out[f["isin"]] = next(iter(found))
    return out


def main(path: str) -> None:
    sheet = openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0]
    head, *body = list(sheet.iter_rows(values_only=True))
    col = {h: i for i, h in enumerate(head)}
    rows = [(r[col["Фонд"]], r[col["Объект инвестирования"]]) for r in body if r[col["Фонд"]]]
    cbr = json.loads((DATA / "cbr_funds.json").read_text(encoding="utf-8"))["funds"]
    funds = match(rows, cbr)
    out = {"as_of": body[0][col["Дата"]].date().isoformat(), "funds": dict(sorted(funds.items()))}
    (DATA / "fund_categories.json").write_text(json.dumps(out, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"фондов в выгрузке: {len(rows)}, сопоставлено ISIN: {len(funds)}")


if __name__ == "__main__":
    main(sys.argv[1])
