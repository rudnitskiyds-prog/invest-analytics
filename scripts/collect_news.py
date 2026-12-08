"""
Сборщик новостей (MarketTwits и Банк России) в news.json: `python -m scripts.collect_news [--out ПУТЬ]`.

Прежний файл по пути --out дополняется (разбор, фильтр и объединение — core/data/news.py).
Сбой одного источника не мешает другому и не теряет прежние записи; если не ответили оба,
файл не меняется и код возврата 1.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

from core.data import news

DATA = Path(__file__).resolve().parents[1] / "public" / "data"


def _previous(path: Path) -> list[dict]:
    """Записи прежнего файла; нет файла или он испорчен — пусто, битые записи отбрасываются."""
    try:
        items = json.loads(path.read_text(encoding="utf-8"))["items"]
        good = []
        for i in items:
            try:
                if dt.datetime.fromisoformat(i["time"]).tzinfo and i["id"] and isinstance(i["title"], str):
                    good.append(i)
            except (ValueError, KeyError, TypeError):
                pass
        return good
    except (OSError, ValueError, KeyError, TypeError) as e:
        if path.exists():
            print(f"прежний файл {path} не прочитан: {type(e).__name__}: {e}", file=sys.stderr)
        return []


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=DATA / "news.json")
    out = ap.parse_args(argv).out

    shares = json.loads((DATA / "tinvest_shares.json").read_text(encoding="utf-8"))["data"]
    dictionary = news.build_dictionary(shares)
    fresh, ok = [], 0
    for name, fetch in (("MarketTwits", lambda: news.fetch_markettwits(dictionary)),
                        ("Банк России", news.fetch_cbr)):
        try:
            items = fetch()
        except Exception as e:  # noqa: BLE001 — любой сбой источника не должен ронять второй
            print(f"::warning::{name}: сбой — {type(e).__name__}: {e}")   # видно в сводке запуска
            continue
        print(f"{name}: прошло фильтр {len(items)}")
        fresh += items
        ok += 1
    if not ok:
        return 1

    items = news.merge(_previous(out), fresh)
    payload = {"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "items": items}
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f".{out.name}.tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(out)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"{out}: записей {len(items)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
