"""Подключает вручную скачанный PDF отчёта: python -m scripts.add_ir_local ТИКЕР ПЕРИОД URL_ИСТОЧНИКА файл.pdf
URL записывается в ir_sources.json (источник на сайте — сайт эмитента), файл кладётся в IR_LOCAL_DIR под именем, которое ждёт collect_ir_reports."""
import json
import os
import shutil
import sys
from pathlib import Path

from scripts import collect_ir_reports as cir


def main(ticker: str, period: str, url: str, pdf: str) -> int:
    if not Path(pdf).read_bytes().startswith(b"%PDF"):
        print("не PDF"); return 1
    src = json.loads(cir.SOURCES.read_text(encoding="utf-8"))
    inn = next((k for k, v in src.items() if isinstance(v, dict) and v.get("ticker") == ticker), None)
    if not inn:
        print("тикер не найден в ir_sources.json"); return 1
    src[inn]["reports"][period] = url
    cir.SOURCES.write_text(json.dumps(src, ensure_ascii=False, indent=1), encoding="utf-8")
    dest = Path(os.environ["IR_LOCAL_DIR"]) / f"{cir.report_id(url)[3:]}.pdf"
    shutil.copyfile(pdf, dest)
    print("ok", inn, period, dest.name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(*sys.argv[1:5]))
