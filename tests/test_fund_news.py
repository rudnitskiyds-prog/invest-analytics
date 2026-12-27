"""Новости фондов из Telegram Investfunds: core/data/fund_news.py и scripts/collect_fund_news. Сети нет."""
from __future__ import annotations

import datetime as dt
import json

import pytest

from core.data import fund_news, news
from scripts import collect_fund_news

WHEN = dt.datetime(2026, 12, 1, 9, 0, tzinfo=dt.timezone.utc)


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    monkeypatch.setattr(news.requests, "get", lambda *a, **k: pytest.fail("запрос в сеть"))
    monkeypatch.setattr(fund_news.time, "sleep", lambda s: None)


def page(*posts):
    return "".join(f'<div data-post="investfundsru/{i}"><div class="tgme_widget_message_text js-message_text">{t}</div>'
                   f'<time datetime="2026-12-01T09:00:00+00:00"></time></div>' for i, t in posts)


def post(text, links=()):
    return {"id": 7, "time": WHEN, "text": text, "links": list(links)}


def test_item_cleans_emoji_hashtags_and_podcast_tail():
    it = fund_news.item(post("#рэнкингПИФ\n\n▶️ 🏗 запускает фонд\n\n🔹Условия 🎯 фонда\n🟦 TER = 2%\n \n💬 Итог\n"
                             "✔️ А здесь подкаст PARUS и Cbonds о центрах."))
    assert (it["title"], it["text"]) == ("Запускает фонд", "🔹\u2002Условия фонда\n🟦\u2002TER = 2%\n\nИтог")
    assert it["url"] == "https://t.me/investfundsru/7" and it["id"] == "if-7"


@pytest.mark.parametrize("text,links", [
    ("#cbondsnew\nCbonds запускает раздел", []),
    ("💬 Подкаст PARUS и Cbonds: выпуск 3", []),
    ("#РОКинтервьюCbonds\nИнтервью", []),
    ("Конгресс: как это было", ["https://cbonds-congress.ru/events/1"]),
    ("Фонд\nРеклама. erid: abc", []),
    ("🔥🔥", []),
])
def test_ads_and_empty_skipped(text, links):
    assert fund_news.item(post(text, links)) is None


def test_ranking_gets_investfunds_logo():
    assert fund_news.item(post("#рэнкингПИФ\nТоп фондов УК «Первая» на Мосбирже"))["logo"] == "fund"


def test_cbonds_mention_in_body_is_not_ad():
    assert fund_news.item(post("Фонды выросли\nПо данным Cbonds, на 5%.", ["https://cbonds.ru/etf/1/"]))


@pytest.mark.parametrize("title,text,logo", [
    ("Паи БПИФ от УК «Первая» доступны на Мосбирже", "", "uk:Первая"),     # УК важнее биржи
    ("Два фонда перешли под управление «Контрада Капитал»", "", "uk:Контрада"),
    ("УК «Новая Компания» открыла фонд", "", "uk:Новая Компания"),
    ("Биткоин-ETF провожают год", "", "crypto"),
    ("Мосбиржа приостановила торги", "УК «Первая» ни при чём", "moex"),
    ("Ключевая ставка – 14%", "", "cbr"),
    ("Госдума приняла закон", "", "gov"),
    ("Рэнкинг фондов", "Лидеры: УК «Первая» и УК «ДОХОДЪ»", "fund"),
    ("Рэнкинг фондов", "Обзор месяца\nОдин из лидеров: УК «Первая»", "fund"),
    ("Фонд начал работу", "УК «Альфа-Капитал» открыла фонд", "uk:Альфа Капитал"),
    ("Первая неделя года", "", "fund"),
])
def test_logo(title, text, logo):
    assert fund_news.logo(title, text) == logo


def test_fetch_pages_newest_first(monkeypatch):
    pages = {None: page((3, "Три"), (4, "Четыре")), 3: page((1, "Один"), (2, "#cbondsnew"))}
    monkeypatch.setattr(news, "_get", lambda url, params=None: pages[(params or {}).get("before")])
    assert [i["id"] for i in fund_news.fetch(keep=3)] == ["if-4", "if-3", "if-1"]


def test_collect_writes_and_keeps_file_on_failure(tmp_path, monkeypatch):
    out = tmp_path / "fund_news.json"
    monkeypatch.setattr(news, "_get", lambda url, params=None: page((1, "Фонд открыт")))
    monkeypatch.setattr(fund_news, "fetch", lambda **k: [fund_news.item(post("Фонд открыт"))])
    assert collect_fund_news.main(["--out", str(out)]) == 0
    before = out.read_text(encoding="utf-8")
    assert json.loads(before)["items"][0]["title"] == "Фонд открыт"
    monkeypatch.undo()
    monkeypatch.setattr(news, "_get", lambda url, params=None: "<html></html>")   # блокировка: постов нет
    assert collect_fund_news.main(["--out", str(out)]) == 1
    assert out.read_text(encoding="utf-8") == before
