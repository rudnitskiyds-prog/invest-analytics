"""Импорт квартальных активов, пенсионных резервов и накоплений НПФ из отчётности Банка России.

    python -m scripts.import_npf_market "<xlsx>" [--out public/data/npf]

Файл содержит листы с показателями на конец квартала. Годовые данные уже даёт import_npf_yields.
"""
from __future__ import annotations

import argparse
import calendar
import hashlib
import json
import re
import tempfile
from datetime import datetime
from pathlib import Path

from scripts.import_npf_yields import ALIASES, MAX_FILE, MONEY, OUT_DIR, _rub, classify, display_name, dumps, norm_key, num, slug

FILE = "market-quarterly.json"


def _invalid_number(message: str) -> None:
    raise ValueError(message)


def read_quarters(xlsx: Path, meta_path: Path) -> list[dict]:
    import openpyxl

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    funds = {norm_key(f["name"]): f for f in meta["funds"]}
    by_id = {f["id"]: f for f in meta["funds"]}
    funds.update({key: by_id[fid] for key, fid in ALIASES.items() if fid in by_id})
    periods = {}
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    try:
        for sheet in wb.worksheets:
            rows = iter(sheet.values)
            title = next(rows, (None,))[0]
            match = re.search(r"по состоянию на (\d{2}\.\d{2}\.\d{4})", str(title))
            if not match:
                raise ValueError(f"{sheet.title}: в заголовке нет даты отчёта")
            date = datetime.strptime(match[1], "%d.%m.%Y").date()
            if date.month % 3 or date.day != calendar.monthrange(date.year, date.month)[1]:
                raise ValueError(f"{sheet.title}: {date} не конец квартала")
            period = date.isoformat()
            if period in periods:
                raise ValueError(f"{sheet.title}: повтор даты {date}")
            next(rows, ())  # дата составления отчёта
            cols = {}
            for i, name in enumerate(next(rows, ())):
                metric = classify(name)
                if metric in MONEY:
                    if metric in cols:
                        raise ValueError(f"{sheet.title}: повтор колонки {metric}")
                    cols[metric] = i
            if cols.keys() != MONEY:
                raise ValueError(f"{sheet.title}: нет колонок {sorted(MONEY - cols.keys())}")

            reported = {}
            for row in rows:
                license_no, name = row[:2]
                if not re.fullmatch(r"\d+(?:/\d+)?", str(license_no).strip()) or not isinstance(name, str) or not name.strip():
                    continue
                key = norm_key(name)
                fund = funds.get(key)
                fid = fund["id"] if fund else "x-" + slug(key)
                amounts = {}
                for metric, i in cols.items():
                    value = num(row[i], f"{sheet.title}, {name}, {metric}", _invalid_number)
                    if value is not None and value < 0:
                        raise ValueError(f"{sheet.title}, {name}: {metric} < 0")
                    amounts[metric] = None if value is None else _rub(value)
                if all(value is None for value in amounts.values()):
                    continue
                if fid in reported:
                    raise ValueError(f"{sheet.title}: повтор фонда {name!r}")
                reported[fid] = {"id": fid, "name": fund["name"] if fund else display_name(name), **amounts}
            if not reported:
                raise ValueError(f"{sheet.title}: нет данных по фондам")
            periods[period] = {"date": period, "funds": list(reported.values())}
    finally:
        wb.close()
    if not periods:
        raise ValueError("В файле нет квартальных данных")
    return [periods[date] for date in sorted(periods)]


def write(periods: list[dict], out: Path) -> None:
    manifest_path = out / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    destination = out / FILE
    existing = json.loads(destination.read_text(encoding="utf-8")) if destination.is_file() else []
    by_date = {p["date"]: p for p in existing + periods}
    data = dumps([by_date[date] for date in sorted(by_date)]).encode()
    if len(data) > MAX_FILE:
        raise ValueError(f"{FILE}: {len(data)} байт больше лимита {MAX_FILE}")
    manifest["files"] = [f for f in manifest["files"] if f["name"] != FILE]
    manifest["files"].append({"name": FILE, "part": "marketQuarters", "bytes": len(data),
                              "records": len(by_date), "sha256": hashlib.sha256(data).hexdigest()})
    with tempfile.TemporaryDirectory(prefix=".npf-market-", dir=out.parent) as tmp:
        stage = Path(tmp)
        (stage / FILE).write_bytes(data)
        (stage / "manifest.json").write_text(dumps(manifest), encoding="utf-8")
        (stage / FILE).replace(destination)
        (stage / "manifest.json").replace(manifest_path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("xlsx", type=Path)
    parser.add_argument("--out", type=Path, default=OUT_DIR)
    args = parser.parse_args()
    periods = read_quarters(args.xlsx, args.out / "meta.json")
    write(periods, args.out)
    for period in periods:
        print(f"{period['date']}: {len(period['funds'])} фондов")


if __name__ == "__main__":
    main()
