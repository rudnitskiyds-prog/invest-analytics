"""Витрина ПИФ Банка России -> public/data/cbr_funds.json.

Источник: https://cbr.ru/RSCI/data_showcase/ (файл mutual_fund_data.xlsx, обновляется ежемесячно;
первый лист — последняя дата). Все ПИФ для неквалифицированных инвесторов: тип (биржевой, открытый,
интервальный, закрытый), стратегия по ПДУ (активная/пассивная) и её индекс/индикатор, вознаграждения,
доходность пая за 1/3/6/12 месяцев. СЧА в файле нет.

Запуск: python -m scripts.import_cbr_funds [путь_к_xlsx]  (без аргумента — скачивает файл с cbr.ru).
"""
from __future__ import annotations

import datetime as dt
import io
import json
import re
import sys
from pathlib import Path

import requests
from openpyxl import load_workbook

URL = "https://cbr.ru/Content/Document/File/193443/mutual_fund_data.xlsx"
OUT = Path(__file__).resolve().parent.parent / "public" / "data" / "cbr_funds.json"
HEADER_ROW = 4  # строка заголовков (1-based)


def _num(v):
    try:
        return round(float(v), 6)
    except (TypeError, ValueError):
        return None


def fee_uk_pct(text):
    """Вознаграждение УК, % от СЧА в год, из текста графы витрины; None, если ставка не однозначна.

    Однозначно: ровно один процент «от … СЧА» и нет сумм в рублях (минимум/потолок меняет фактическую
    ставку). Ступени («•», «;»): берётся последняя, только если она «после …» или «с <даты>» без конца срока.
    """
    steps = [x for x in re.split(r"[•;]", str(text or "")) if x.strip()]
    if not steps or re.search(r"руб", str(text), re.I):
        return None
    last = steps[-1]
    # ponytail: дата начала последней ступени не сравнивается с датой витрины; будущих ставок в файле нет
    if len(steps) > 1 and (not re.search(r"после|\bс\s+\d", last) or re.search(r"\bпо\s+\d|\bдо\s+\d", last)):
        return None
    pcts = re.findall(r"(\d+(?:[.,]\d+)?)\s*%", last)
    if len(pcts) != 1 or not re.search(r"СЧА|чистых активов", last):
        return None
    return float(pcts[0].replace(",", "."))


def fee_total_pct(uk, infra, other):
    """Вознаграждение УК + инфраструктуры + прочие расходы, % СЧА в год (для «не более» — верхняя граница).
    None, если хотя бы одна из трёх ставок не однозначна; «не предусмотрено» — 0.
    Лимит прочих расходов выше 3 % СЧА («10 % от СЧА», «90 % от СЧА») — формальный потолок, а не расход:
    тогда берутся только вознаграждения УК и инфраструктуры."""
    parts = [0.0 if str(t or "").strip().lower() == "не предусмотрено" else fee_uk_pct(t) for t in (uk, infra, other)]
    if None in parts[:2] or not parts[0] or parts[2] is None:
        return None
    return round(parts[0] + parts[1] + (parts[2] if parts[2] <= 3 else 0.0), 4)


def _txt(v):
    s = re.sub(r"\s+", " ", str(v or "")).strip()
    return None if not s or s.lower() == "не предусмотрено" else s


def parse(wb) -> dict:
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    asof = re.search(r"(\d{2}\.\d{2}\.\d{4})", " ".join(str(x) for x in rows[1] if x) or "")
    funds = []
    for r in rows[HEADER_ROW:]:
        if not r or not r[1] or r[3] not in ("Биржевой", "Открытый", "Интервальный", "Закрытый"):
            continue  # служебные строки (нумерация колонок, примечания)
        isin = str(r[2] or "").strip()
        funds.append({
            "isin": isin if isin.startswith("RU") else None, "name": _txt(r[1]), "rules_no": _txt(r[0]),
            "type": _txt(r[3]), "category": _txt(r[4]), "status": _txt(r[5]),
            "uk": _txt(r[6]), "site": _txt(r[8]),
            "strategy": (_txt(r[10]) or "").lower() or None, "index": _txt(r[11]), "deviation": _txt(r[12]),
            "fee_uk": _txt(r[13]), "fee_success": _txt(r[14]), "fee_max": _txt(r[16]),
            "fee_uk_pct": fee_uk_pct(r[13]), "fee_total_pct": fee_total_pct(r[13], r[15], r[16]),
            "income_payout": (_txt(r[17]) or "").lower() == "предусмотрено",
            "ret_1m": _num(r[21]), "ret_3m": _num(r[22]), "ret_6m": _num(r[23]), "ret_12m": _num(r[24]),
        })
    as_of = dt.datetime.strptime(asof.group(1), "%d.%m.%Y").date().isoformat() if asof else None
    return {"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "as_of": as_of,
            "source": "Банк России, витрина данных ПИФ", "source_url": "https://cbr.ru/RSCI/data_showcase/",
            "funds": funds}


def main(argv: list[str]) -> int:
    if argv:
        wb = load_workbook(argv[0], read_only=True, data_only=True)
    else:
        try:
            resp = requests.get(URL, timeout=60, headers={"User-Agent": "Mozilla/5.0 invest-platform/0.1"})
            resp.raise_for_status()
        except requests.RequestException as e:
            # cbr.ru отдаёт 403 части адресов (в т. ч. серверам GitHub): прежний файл остаётся, весь сбор не краснеет
            print(f"::warning::Витрина ПИФ не скачана ({e}). Данные прежние; обновить: "
                  "python -m scripts.import_cbr_funds путь/к/mutual_fund_data.xlsx")
            return 0
        wb = load_workbook(io.BytesIO(resp.content), read_only=True, data_only=True)
    data = parse(wb)
    if len(data["funds"]) < 100:  # защита от неожиданного формата: рабочий файл не затираем
        print(f"ОШИБКА: найдено только {len(data['funds'])} фондов — формат файла изменился?", file=sys.stderr)
        return 1
    if OUT.exists():  # тот же выпуск витрины — файл не трогаем (ежедневный запуск без лишних коммитов)
        old = json.loads(OUT.read_text(encoding="utf-8"))
        if old.get("as_of") == data["as_of"] and old.get("funds") == data["funds"]:
            print(f"витрина на {data['as_of']} не изменилась")
            return 0
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"фондов: {len(data['funds'])}, на дату {data['as_of']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
