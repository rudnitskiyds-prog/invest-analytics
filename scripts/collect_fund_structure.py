"""Структура портфеля ПИФ с сайтов УК -> public/data/fund_structure.json.

Фонды — из public/data/cbr_funds.json (статус «Сформирован», есть ISIN), УК — из реестра
core/data/uk_structure.PARSERS. Сбой одной УК не роняет остальные; если не получено ни одного фонда —
файл не меняется. Запись через временный файл + os.replace.
Запуск: python -m scripts.collect_fund_structure (нужна сеть).
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys

from core.data import uk_structure
from scripts.collect_zpif_stats import DATA, _load


def main() -> int:
    funds = [f for f in (_load("cbr_funds").get("funds") or []) if f.get("status") == "Сформирован"]
    out, failed, not_found = {}, dict(uk_structure.FAILED_KNOWN), {}
    for uk, parse in uk_structure.PARSERS.items():
        mine = [f for f in funds if f["uk"] == uk]
        try:
            got = parse(mine)
        except Exception as e:  # сайт УК: одна УК не роняет сборку
            failed[uk] = f"{type(e).__name__}: {str(e)[:160]}"
            print(f"  {uk}: {failed[uk]}", file=sys.stderr)
            continue
        for isin, r in got.items():
            out[isin] = {"uk": uk, **r}
        if not got:
            failed[uk] = "на сайте не найдено структуры ни для одного фонда из cbr_funds.json"
        nf = sum(1 for f in mine if f.get("isin") not in got)
        if nf:
            not_found[uk] = nf
        print(f"{uk}: структура у {len(got)} из {len(mine)} фондов")
    if not out:
        print("ОШИБКА: не получено ни одного фонда — файл не меняем", file=sys.stderr)
        return 1
    tmp = DATA / "fund_structure.tmp"
    tmp.write_text(json.dumps({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                               "source": "Сайты управляющих компаний (раскрытие информации)",
                               "funds": out, "failed": failed, "not_found": not_found},
                              ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, DATA / "fund_structure.json")
    print(f"Итого фондов: {len(out)}; не подключены: {', '.join(failed) or '—'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
