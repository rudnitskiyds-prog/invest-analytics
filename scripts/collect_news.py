"""
Сборщик новостей (MarketTwits и Банк России) в news.json: `python -m scripts.collect_news [--out ПУТЬ]`.

Публикуются только записи после модели (edited=true); Банк России отключён (PUBLISH_CBR); старые необработанные
записи уходят в "pending" и переобрабатываются моделью после свежих. Прежний файл по пути --out дополняется (разбор, фильтр и объединение — core/data/news.py; жёсткий фильтр,
склейка и правка моделью — core/data/news_editor.py). Ключ модели — только из GEMINI_API_KEY или ANTHROPIC_API_KEY (Gemini в приоритете); без него или
с --no-llm работает запасной режим (edited=false). Сбой одного источника не мешает другому и не теряет прежние записи; если не ответили оба,
файл не меняется и код возврата 1.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
from pathlib import Path

from core.data import news, news_editor

DATA = Path(__file__).resolve().parents[1] / "public" / "data"
PUBLISH_CBR = False   # публикации Банка России временно не собираем и из выдачи удаляем (решение владельца)
PENDING_MAX = 300     # старые не отредактированные записи ждут переобработки моделью; самые старые отбрасываются


def _previous(path: Path, key: str = "items") -> list[dict]:
    """Записи прежнего файла (items или pending); нет файла или он испорчен — пусто, битые записи отбрасываются."""
    try:
        items = json.loads(path.read_text(encoding="utf-8"))[key]
        good = []
        for i in items:
            try:
                if dt.datetime.fromisoformat(i["time"]).tzinfo and i["id"] and isinstance(i["title"], str):
                    good.append(i)
            except (ValueError, KeyError, TypeError):
                pass
        return good
    except (OSError, ValueError, KeyError, TypeError) as e:
        if path.exists() and key == "items":
            print(f"прежний файл {path} не прочитан: {type(e).__name__}: {e}", file=sys.stderr)
        return []


def _previous_seen(path: Path) -> dict:
    try:
        seen = json.loads(path.read_text(encoding="utf-8"))["seen"]
        return {k: v for k, v in seen.items() if isinstance(v, str) and (v in ("kept", "dropped") or re.fullmatch(r"fail:\d+", v))} if isinstance(seen, dict) else {}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=DATA / "news.json")
    ap.add_argument("--no-llm", action="store_true", help="без языковой модели: запасной режим")
    args = ap.parse_args(argv)
    out = args.out

    shares = json.loads((DATA / "tinvest_shares.json").read_text(encoding="utf-8"))["data"]
    dictionary = news.build_dictionary(shares)
    mt_items, cbr_items, ok = [], [], 0
    sources = [("MarketTwits", lambda: news.fetch_markettwits(dictionary), mt_items)]
    if PUBLISH_CBR:
        sources.append(("Банк России", news.fetch_cbr, cbr_items))
    for name, fetch, bucket in sources:
        try:
            items = fetch()
        except Exception as e:  # noqa: BLE001 — любой сбой источника не должен ронять второй
            print(f"::warning::{name}: сбой — {type(e).__name__}: {e}")   # видно в сводке запуска
            continue
        print(f"{name}: прошло фильтр {len(items)}")
        bucket += items
        ok += 1
    if not ok:
        return 1

    name = news_editor.provider()[0]
    use_llm = bool(name) and not args.no_llm
    # на сайт — только записи после модели (edited); остальные прежние — в очередь на переобработку (pending)
    prev_all = [i for i in _previous(out) if i.get("source") != "Банк России"]
    old = [i for i in prev_all if i.get("edited")]
    done = {i["id"] for i in old}
    now = dt.datetime.now(dt.timezone.utc)
    redo = list({i["id"]: i for i in [*_previous(out, "pending"), *(i for i in prev_all if not i.get("edited"))]
                 if i["id"] not in done and i.get("source") != "Банк России"
                 and dt.datetime.fromisoformat(i["time"]) >= now - dt.timedelta(     # срок жизни как в news.merge
                     days=news.KEEP_DAYS_TICKERS if i.get("tickers") else news.KEEP_DAYS)}.values())
    res = news_editor.run(mt_items, prev_all, _previous_seen(out), DATA, use_llm=use_llm, redo=redo)
    res["records"] = [r for r in res["records"] if r["edited"]]   # запасной режим новых записей не публикует
    stats = res["stats"]
    official = []
    for i in cbr_items:                    # официальные: не переписываем, только жёсткий фильтр
        reason = news_editor.hard_filter(i["title"])
        if reason:
            stats[f"фильтр: {reason}"] += 1
        else:
            official.append(i)
    # старые записи канала: источник и ссылку на пост больше не показываем
    old = [{**i, "source": None, "url": None} if i.get("source") == "MarketTwits" else i
           for i in old if i["id"] not in res["absorbed"]]
    items = news.merge(old, [*res["records"], *official])
    pending_all = sorted(res["pending"], key=lambda r: r["time"], reverse=True)
    pending = pending_all[:PENDING_MAX]
    truncated = len(pending_all) - len(pending)
    if not use_llm and not items:
        print("::warning::Редактор: модели нет, файл не изменён")
        return 0
    payload = {"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "items": items,
               "pending": pending, "seen": res["seen"]}
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f".{out.name}.tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(out)
    finally:
        tmp.unlink(missing_ok=True)
    print(f"{out}: записей {len(items)}, ждут переобработки {len(pending)}")
    if not use_llm:
        print("::warning::Редактор: без ключа/модели новые записи не публикуются")
    filtered = {k: v for k, v in stats.items() if k.startswith("фильтр: ")}
    print(f"Редактор ({name if use_llm else 'запасной режим'}): получено {stats['received'] + len(cbr_items)}, "
          f"отсеяно фильтром {sum(filtered.values())} ({', '.join(f'{k[8:]} {v}' for k, v in filtered.items()) or '—'}), "
          f"склеено постов {stats['merged posts']}, отредактировано {stats['edited']}, "
          f"отброшено моделью {stats['dropped by model']}, отложено {stats['deferred']}, "
          f"переобработка: в очереди {len(redo)}, осталось {len(pending)}, усечено pending {truncated}")
    if stats["deferred"]:
        print(f"::warning::Редактор: отложено до следующего запуска {stats['deferred']} (сбоев модели {stats['failed']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
