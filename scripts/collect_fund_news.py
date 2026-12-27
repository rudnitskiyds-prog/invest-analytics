"""
Новости фондов (Telegram Investfunds) в fund_news.json: `python -m scripts.collect_fund_news [--out ПУТЬ]`.

При сбое источника файл не меняется, код возврата 1.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path

from core.data import fund_news

DATA = Path(__file__).resolve().parents[1] / "public" / "data"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=DATA / "fund_news.json")
    out = ap.parse_args(argv).out
    try:
        items = fund_news.fetch()
    except Exception as e:  # noqa: BLE001 — любой сбой источника не должен стирать прежний файл
        print(f"::warning::Новости фондов: сбой — {type(e).__name__}: {e}")
        return 1
    if not items:
        print("::warning::Новости фондов: пусто, файл не изменён")
        return 1
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f".{out.name}.tmp")
    tmp.write_text(json.dumps({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "items": items},
                              ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(out)
    print(f"{out}: записей {len(items)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
