"""Поток новостей: разбор, фильтр, объединение (core/data/news.py) и сборщик scripts/collect_news. Сети нет."""
from __future__ import annotations

import datetime as dt
import json

import pytest

from core.data import news
from scripts import collect_news

NOW = dt.datetime(2026, 3, 10, 12, 0, tzinfo=dt.timezone.utc)
SHARES = [{"ticker": t, "name": n, "sector": s} for t, n, s in (
    ("SBER", "Сбербанк", "financial"), ("SBERP", "Сбербанк - привилегированные акции", "financial"),
    ("GAZP", "Газпром", "energy"), ("SIBN", "Газпром нефть", "energy"), ("MGNT", "Магнит", "consumer"),
    ("PLZL", "Полюс", "materials"), ("LENT", "Лента", "consumer"), ("OZON", "Озон", "consumer"),
    ("MOEX", "Московская Биржа", "financial"), ("T", "Т-Технологии", "financial"))]
D = news.build_dictionary(SHARES)


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    monkeypatch.setattr(news.requests, "get", lambda *a, **k: pytest.fail("запрос в сеть"))


@pytest.mark.parametrize("text,title", [
    ("🇷🇺#россия #инфляция\nИнфляция в РФ ускорилась 🔥", "Инфляция в РФ ускорилась"),
    ("#россия #инфляция Инфляция ускорилась", "Инфляция ускорилась"),
    ("#SBER отчитался по #МСФО", "SBER отчитался по МСФО"),
    ("Первая строка\n\nВторая   строка", "Первая строка\nВторая строка"),
    ("🔥🔥\n#нефть", ""),
    ("", ""),
])
def test_clean_title(text, title):
    assert news.clean_title(text) == title


def test_clean_title_keeps_long_post_whole():
    text = "Слово " + "слово " * 200
    assert news.clean_title(text) == text.strip()


@pytest.mark.parametrize("text,tickers", [
    ("Прибыль Сбербанка выросла", ["SBER"]),
    ("Сберу и Газпрому", ["SBER", "GAZP"]),
    ("Добыча Газпром нефти", ["SIBN"]),                      # не GAZP
    ("Выручка «Магнита» выросла", ["MGNT"]),
    ("Магнитная буря и магнит на холодильнике", []),
    ("Экспедиция на полюс, лента новостей, озон в атмосфере", []),
    ("Акции «Полюса» и Озона", ["OZON", "PLZL"]),
    ("Объём торгов вырос — Мосбиржа", []),
    ("Экспорт газа упадёт — Газпром", []),                   # источник, а не предмет
    ("#SBER #SBER Сбербанк", ["SBER"]),
    ("#T отчитался", []),                                    # американская AT&T
    ("🇷🇺 #T отчитался", ["T"]),
])
def test_find_tickers(text, tickers):
    assert sorted(news.find_tickers(text, D)) == sorted(tickers)


@pytest.mark.parametrize("text", [
    "Биткоин обновил максимум на фоне ставки ЦБ РФ", "#BTC = 100000",
    "#AAPL Apple увеличила дивиденды", "🇺🇸 Инфляция в США 3%",
    "Вебинар о дивидендах Сбера", "Сбер: дивиденды. Подписывайтесь, промокод внутри",
    "Реклама. Дивиденды Сбера. erid: abc", "#геополитика переговоры по санкциям против РФ",
])
def test_classify_rejects(text):
    assert news.classify(text, D) is None


def test_classify_rejects_channel_invite_link():
    text = "Сбер объявил дивиденды"
    assert news.classify(text, D, ["https://t.me/+AbCd"]) is None
    assert news.classify(text, D, ["https://t.me/other_channel"]) is None
    assert news.classify(text, D, ["https://t.me/markettwits/15"]) is not None


def test_classify_marks():
    rate = news.classify("🇷🇺 Банк России сохранил ключевую ставку на уровне 16%", D)
    assert (rate["topic"], rate["photo"], rate["important"], rate["tickers"]) == ("rate", "rate", True, [])
    div = news.classify("Сбер рекомендовал дивиденды 35 руб", D)
    assert (div["topic"], div["photo"], div["important"], div["tickers"]) == ("companies", "dividends", True, ["SBER"])
    gold = news.classify("🇺🇸 Золото подорожало до $3000", D)    # сырьё берём и без РФ, но не «важное»
    assert (gold["topic"], gold["photo"], gold["important"]) == ("commodities", "gold", False)


def test_classify_word_ahead_is_not_a_calendar_post():
    # «ВПЕРЕДИ» — заголовок анонса; обычное слово «впереди» не должно отсеивать новость
    assert news.classify("Сбер: дивиденды за 2026 год ещё впереди", D) is not None


def _post(pid, body, time="2026-03-10T12:00:00+00:00"):
    return (f'<div class="tgme_widget_message js-widget_message" data-post="markettwits/{pid}">{body}'
            f'<a class="tgme_widget_message_date"><time datetime="{time}">12:00</time></a></div>')


def test_parse_telegram():
    page = (
        _post(1, '<a class="tgme_widget_message_reply" href="https://t.me/markettwits/0">'
                 '<div class="tgme_widget_message_text js-message_reply_text">СТАРАЯ ЦИТАТА про биткоин</div></a>'
                 '<div class="tgme_widget_message_text js-message_text">Сбер:<br/>дивиденды <a href="https://e-disclosure.ru/x">тут</a></div>',
              "2026-03-10T15:00:00+03:00")
        + _post(2, '<div class="tgme_widget_message_text js-message_text">Газпром отчёт</div>'
                   '<a class="tgme_widget_message_link_preview" href="https://gazprom.ru/news">'
                   '<div class="link_preview_title">ЗАГОЛОВОК ПРЕВЬЮ</div></a>')
        + _post(3, '<a class="tgme_widget_message_photo_wrap" href="https://t.me/markettwits/3"></a>')
        + '<div data-post="markettwits/4"><div class="js-message_text">без времени</div></div>')
    posts = news.parse_telegram(page)
    assert [(p["id"], p["text"], p["links"]) for p in posts] == [
        (1, "Сбер:\nдивиденды тут", ["https://e-disclosure.ru/x"]),
        (2, "Газпром отчёт", ["https://gazprom.ru/news"]),
        (3, "", [])]
    assert posts[0]["time"] == NOW
    assert news.telegram_item(posts[2], D) is None
    item = news.telegram_item(posts[0], D)
    assert (item["id"], item["url"], item["origin_url"]) == ("mt-1", "https://t.me/markettwits/1", "https://e-disclosure.ru/x")


@pytest.mark.parametrize("url", ["javascript:alert(1)", "data:text/html,x", "ftp://a.ru/x", "//a.ru", "https://", "https://a.ru/<x>"])
def test_non_http_links_rejected(url):
    post = {"id": 1, "time": NOW, "text": "Сбер рекомендовал дивиденды", "links": [url]}
    assert news.telegram_item(post, D)["origin_url"] is None
    assert news.cbr_item("О ключевой ставке", url, "g", "Tue, 10 Mar 2026 13:30:00 +0300", "Новости") is None


def test_cbr_item_and_empty_rss():
    item = news.cbr_item("Банк России сохранил ключевую ставку", "https://www.cbr.ru/press/1", "g",
                         "Tue, 10 Mar 2026 13:30:00 +0300", "Новости")
    assert (item["time"], item["topic"], item["important"]) == ("2026-03-10T10:30:00+00:00", "rate", True)
    with pytest.raises(ValueError):
        news.parse_cbr_rss('<?xml version="1.0" encoding="utf-8"?><rss><channel/></rss>')


def test_empty_telegram_page_is_a_failure(monkeypatch):
    monkeypatch.setattr(news, "_get", lambda *a, **k: "<html></html>")
    with pytest.raises(ValueError):
        news.fetch_markettwits(D)


def _item(i, title, hours=0.0, now=NOW):
    return {"id": str(i), "time": (now - dt.timedelta(hours=hours)).isoformat(timespec="seconds"), "title": title}


def _ids(items):
    return [i["id"] for i in items]


def test_merge_duplicates():
    assert news.merge([], [], NOW) == []
    assert news.merge([_item("a", "старый текст", 1)], [_item("a", "новый текст", 1)], NOW)[0]["title"] == "новый текст"
    same = [_item("late", "Сбер увеличил прибыль на 10%", 1), _item("early", "Сбер увеличил прибыль на 10% !", 5)]
    assert _ids(news.merge([], same, NOW)) == ["early"]
    numbers = [_item("a", "IMOEX на открытии = -0.3%", 2), _item("b", "IMOEX на открытии = +0.3%", 1)]
    assert _ids(news.merge([], numbers, NOW)) == ["b", "a"]
    day_apart = [_item("a", "Торги открылись", 30), _item("b", "Торги открылись", 1)]
    assert _ids(news.merge([], day_apart, NOW)) == ["b", "a"]


def test_merge_age_and_count_limits():
    edge = news.KEEP_DAYS * 24
    old = [_item("edge", "ровно срок", edge), _item("gone", "старше срока", edge + 1)]
    assert _ids(news.merge(old, [], NOW)) == ["edge"]
    many = [_item(f"n{i}", f"новость номер {i}", i / 1000) for i in range(news.MAX_ITEMS + 5)]
    assert len(news.merge(many, [], NOW)) == news.MAX_ITEMS


# ---------------------------------------------------------------- scripts.collect_news

def _fresh(i, title):
    return _item(i, title, 1, dt.datetime.now(dt.timezone.utc))


def _boom(*a, **k):
    raise RuntimeError("недоступен")


def _run(monkeypatch, tmp_path, mt, cbr, previous=None):
    monkeypatch.setattr(news, "fetch_markettwits", mt)
    monkeypatch.setattr(news, "fetch_cbr", cbr)
    out = tmp_path / "news.json"
    if previous is not None:
        out.write_text(previous, encoding="utf-8")
    return collect_news.main(["--out", str(out)]), out


@pytest.mark.parametrize("broken", ["mt", "cbr"])
def test_collect_one_source_fails(monkeypatch, tmp_path, broken):
    ok = lambda *a: [_fresh("new", "свежая новость")]
    prev = json.dumps({"items": [_fresh("old", "прежняя запись")]})
    code, out = _run(monkeypatch, tmp_path, _boom if broken == "mt" else ok, _boom if broken == "cbr" else ok, prev)
    assert code == 0
    assert sorted(_ids(json.loads(out.read_text(encoding="utf-8"))["items"])) == ["new", "old"]
    assert [p.name for p in tmp_path.iterdir()] == ["news.json"]


def test_collect_both_fail_keeps_file(monkeypatch, tmp_path):
    code, out = _run(monkeypatch, tmp_path, _boom, _boom, "прежнее содержимое")
    assert code == 1 and out.read_text(encoding="utf-8") == "прежнее содержимое"


@pytest.mark.parametrize("previous", [None, "не json", "[]", '{"items": 5}', '{"items": [{"id": "x"}]}',
                                      '{"items": [{"id": "x", "title": "t", "time": "вчера"}]}'])
def test_collect_broken_previous_file(monkeypatch, tmp_path, previous):
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_fresh("new", "свежая")], lambda: [], previous)
    assert code == 0 and _ids(json.loads(out.read_text(encoding="utf-8"))["items"]) == ["new"]


@pytest.mark.parametrize("bad", [{"title": None}, {"time": "2026-03-10T12:00:00"}], ids=["title-null", "time-без-пояса"])
def test_collect_previous_file_with_wrong_types(monkeypatch, tmp_path, bad):
    prev = json.dumps({"items": [{**_fresh("old", "прежняя"), **bad}]})
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_fresh("new", "свежая")], lambda: [], prev)
    assert code == 0 and "new" in _ids(json.loads(out.read_text(encoding="utf-8"))["items"])


@pytest.mark.parametrize("text, title", [
    ("ДОХОДЫ БЮДЖЕТА РФ МОГУТ ПРЕВЫСИТЬ ПЛАН\n— ПУТИН", "Доходы бюджета РФ могут превысить план\n— В.В. Путин"),
    ("— ЧЕМЕЗОВ\n10 РУБ/АКЦ", "— Чемезов\n10 руб/акц"),
    ("Владимир Путин и В.В. Путин, поручение Путина", "Владимир Путин и В.В. Путин, поручение В.В. Путина"),
    ("Позволить Эльвире Набиуллиной остаться", "Позволить Эльвире Набиуллиной остаться"),
    ("АКЦИИ РОССИЙСКОЙ ДОЧКИ И КИТАЙСКИЙ СПРОС В РОССИИ", "Акции российской дочки и китайский спрос в России"),
    ("SBER: прибыль по МСФО выросла", "SBER: прибыль по МСФО выросла"),
    ("акционеры Инарктика одобрили дивиденды\nотсечка", "Акционеры Инарктика одобрили дивиденды\nотсечка"),
    ("iPhone подорожал", "iPhone подорожал"),
    ("ПРЕЗИДЕНТ ВЛАДИМИР ПУТИН ПОДПИСАЛ УКАЗ", "Президент Владимир Путин подписал указ"),
    ("ГЛАВА ЦБ ЭЛЬВИРА НАБИУЛЛИНА ЗАЯВИЛА", "Глава ЦБ Эльвира Набиуллина заявила"),
    ("Путин В.В. подписал, Силуанов Антон тоже", "Путин В.В. подписал, Силуанов Антон тоже"),
    ("Владимир Владимирович Путин", "Владимир Владимирович Путин"),
    ("Павел Лавров, Анна Новак и Новак Джокович", "Павел Лавров, Анна Новак и Новак Джокович"),
    ("Президент Путин заявил: ставка высока, считает Силуанов", "Президент В.В. Путин заявил: ставка высока, считает А.Г. Силуанов"),
])
def test_clean_title_caps_and_initials(text, title):
    assert news.clean_title(text) == title


def test_merge_keeps_company_news_longer():
    now = dt.datetime(2026, 12, 8, tzinfo=dt.timezone.utc)
    old = (now - dt.timedelta(days=60)).isoformat()
    items = [{"id": "a", "time": old, "title": "про бумагу", "tickers": ["SBER"]},
             {"id": "b", "time": old, "title": "общая новость", "tickers": []}]
    assert [i["id"] for i in news.merge([], items, now=now)] == ["a"]
