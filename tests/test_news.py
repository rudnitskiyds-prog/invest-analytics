"""Поток новостей: разбор, фильтр, объединение (core/data/news.py) и сборщик scripts/collect_news. Сети нет."""
from __future__ import annotations

import datetime as dt
import json

import pytest

from core.data import news, news_editor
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
    # ключ из окружения разработчика не должен уйти в сеть; тесты с моделью задают ключ и подмену сами
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setattr(news_editor.requests, "post", lambda *a, **k: pytest.fail("запрос к модели"))
    monkeypatch.setattr(news_editor.time, "sleep", lambda s: None)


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


def _edited_rec(i, title, **kw):
    return {**_fresh(i, title), "text": "", "why": None, "url": None, "origin_url": None, "source": None, "tickers": [],
            "topic": "market", "photo": "market", "important": False, "edited": True, "merged": 1, "members": [i], **kw}


def _model(monkeypatch):
    """Подмена модели: каждый кластер одобряется с заголовком «ЦБ сохранил ключевую ставку»."""
    titles = iter(["ЦБ сохранил ключевую ставку", "Ключевая ставка осталась прежней", "Ставка не изменилась"] * 3)

    class R:
        status_code = 200

        def json(self):
            obj = {"keep": True, "title": next(titles), "text": "Ставка осталась на уровне 21 %.",
                   "why": "", "tickers": [], "topic": "rate"}
            return {"content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False)}]}

    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    monkeypatch.setattr(news_editor.requests, "post", lambda *a, **k: R())


@pytest.mark.parametrize("broken", ["mt", "cbr"])
def test_collect_one_source_fails(monkeypatch, tmp_path, broken):
    # источник Банка России включаем нарочно: проверяем независимость источников, а не отключение (см. test_collect_cbr_*)
    monkeypatch.setattr(collect_news, "PUBLISH_CBR", True)
    cbr = lambda: [{**_fresh("cbr-new", "О ключевой ставке"), "source": "Банк России", "url": "https://cbr.ru/x"}]
    prev = json.dumps({"items": [_edited_rec("old", "прежняя запись")]})
    code, out = _run(monkeypatch, tmp_path, _boom if broken == "mt" else lambda *a: [], _boom if broken == "cbr" else cbr, prev)
    assert code == 0
    assert sorted(_ids(json.loads(out.read_text(encoding="utf-8"))["items"])) == (["cbr-new", "old"] if broken == "mt" else ["old"])
    assert [p.name for p in tmp_path.iterdir()] == ["news.json"]


def test_collect_mt_fails_alone_keeps_file_when_cbr_off(monkeypatch, tmp_path):
    code, out = _run(monkeypatch, tmp_path, _boom, lambda: pytest.fail("Банк России не запрашивается"), "прежнее")
    assert code == 1 and out.read_text(encoding="utf-8") == "прежнее"


def test_collect_both_fail_keeps_file(monkeypatch, tmp_path):
    code, out = _run(monkeypatch, tmp_path, _boom, _boom, "прежнее содержимое")
    assert code == 1 and out.read_text(encoding="utf-8") == "прежнее содержимое"


@pytest.mark.parametrize("previous", [None, "не json", "[]", '{"items": 5}', '{"items": [{"id": "x"}]}',
                                      '{"items": [{"id": "x", "title": "t", "time": "вчера"}]}'])
def test_collect_broken_previous_file(monkeypatch, tmp_path, previous):
    _model(monkeypatch)       # без модели новые записи не публикуются, поэтому проверяем с ней
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [], previous)
    assert code == 0 and _ids(json.loads(out.read_text(encoding="utf-8"))["items"]) == ["mt-1"]


@pytest.mark.parametrize("bad", [{"title": None}, {"time": "2026-03-10T12:00:00"}], ids=["title-null", "time-без-пояса"])
def test_collect_previous_file_with_wrong_types(monkeypatch, tmp_path, bad):
    _model(monkeypatch)
    prev = json.dumps({"items": [{**_edited_rec("old", "прежняя"), **bad}]})
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [], prev)
    assert code == 0 and _ids(_read(out)["items"]) == ["mt-1"], "битая прежняя запись отброшена, новая опубликована"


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


# ---------------------------------------------------------------- collect_news: редактор

def _mt(i, raw, hours=1):
    return {**_fresh(f"mt-{i}", raw), "url": f"https://t.me/markettwits/{i}", "source": "MarketTwits",
            "_raw": raw, "_links": [], "tickers": [], "topic": "market", "photo": "market", "important": False,
            "origin_url": None}


def _read(out):
    return json.loads(out.read_text(encoding="utf-8"))


def test_collect_fallback_summary_and_channel_hidden(monkeypatch, tmp_path, capsys):
    kept = _edited_rec("mt-0", "прежняя запись канала", source="MarketTwits", url="https://t.me/markettwits/0")
    legacy = {**_fresh("mt-5", "старая запись без модели"), "source": "MarketTwits", "url": "https://t.me/markettwits/5"}
    mt = [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21%"), _mt(2, "Промокод на скидку в банке"),
          _mt(3, "⬇️🇷🇺#IMOEX = -0.3%")]
    code, out = _run(monkeypatch, tmp_path, lambda *a: mt, lambda: pytest.fail("Банк России не запрашивается"),
                     json.dumps({"items": [kept, legacy]}))
    assert code == 0
    data = _read(out)
    items = {i["id"]: i for i in data["items"]}
    assert set(items) == {"mt-0"}, "без модели новые и не отредактированные записи не публикуются"
    assert (items["mt-0"]["source"], items["mt-0"]["url"]) == (None, None), "у старых записей канала источник обнулён"
    assert [p["id"] for p in data["pending"]] == ["mt-5"], "необработанная старая запись ждёт модель"
    assert set(data) == {"updated", "items", "pending", "seen"}
    assert "_raw" not in out.read_text(encoding="utf-8") and "_links" not in out.read_text(encoding="utf-8")
    text = capsys.readouterr().out
    assert "Редактор (запасной режим)" in text and "получено 3" in text and "отсеяно фильтром 2" in text
    assert "реклама 1" in text and "голое движение 1" in text and "склеено постов 0" in text
    assert "без ключа/модели новые записи не публикуются" in text


def test_collect_no_llm_flag_ignores_key(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-secret")      # post() подменён на pytest.fail
    monkeypatch.setattr(news, "fetch_markettwits", lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21%")])
    monkeypatch.setattr(news, "fetch_cbr", lambda: [])
    out = tmp_path / "news.json"
    assert collect_news.main(["--out", str(out), "--no-llm"]) == 0
    assert not out.exists(), "без модели и с пустым items файл не создаётся"
    captured = capsys.readouterr()
    assert "модели нет, файл не изменён" in captured.out and "sk-test-secret" not in captured.out + captured.err


def test_collect_with_key_uses_model_and_never_prints_key(monkeypatch, tmp_path, capsys):
    sent = []

    class R:
        status_code = 200

        def json(self):
            obj = {"keep": True, "title": "ЦБ сохранил ключевую ставку", "text": "Ставка осталась на уровне 21 %.",
                   "why": "", "tickers": [], "topic": "rate"}
            return {"content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False)}]}

    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-secret")
    monkeypatch.setattr(news_editor.requests, "post", lambda url, **k: sent.append((url, k["headers"]["x-api-key"])) or R())
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [])
    assert code == 0 and sent == [(news_editor.API_URL, "sk-test-secret")]
    rec = _read(out)["items"][0]
    assert (rec["edited"], rec["title"], rec["source"], rec["url"]) == (True, "ЦБ сохранил ключевую ставку", None, None)
    assert _read(out)["seen"] == {"mt-1": "kept"}
    captured = capsys.readouterr()
    assert "Редактор (anthropic)" in captured.out and "отредактировано 1" in captured.out
    assert "sk-test-secret" not in captured.out + captured.err and "sk-test-secret" not in out.read_text(encoding="utf-8")


def test_collect_model_failure_defers_and_warns(monkeypatch, tmp_path, capsys):
    class R:
        status_code = 500

    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    monkeypatch.setattr(news_editor.requests, "post", lambda *a, **k: R())
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [])
    assert code == 0 and _read(out)["items"] == []
    assert "::warning::Редактор: отложено до следующего запуска 1" in capsys.readouterr().out


def test_collect_both_fail_does_not_touch_seen_or_call_model(monkeypatch, tmp_path):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    code, out = _run(monkeypatch, tmp_path, _boom, _boom, '{"items": [], "seen": {"a": "kept"}}')
    assert code == 1 and out.read_text(encoding="utf-8") == '{"items": [], "seen": {"a": "kept"}}'


def test_telegram_item_exposes_raw_and_links_for_editor():
    post = {"id": 7, "time": NOW, "text": "#SBER Сбербанк рекомендовал дивиденды", "links": ["https://e-disclosure.ru/x"]}
    item = news.telegram_item(post, D)
    assert item["_raw"] == post["text"] and item["_links"] == post["links"] and item["id"] == "mt-7"


@pytest.mark.parametrize("url, ad", [
    ("https://v.sber.ru/pay?utm_source=tg&erid=2W5", True), ("https://a.ru/x?a=1&amp;utm_medium=x", False), ("https://a.ru/x?a=1&amp;erid=2V", True),
    ("https://a.ru/x?erid=2V", True), ("https://t.me/+abc", True), ("https://www.moex.com/n106802", False),
    ("https://ratings.ru/ratings/press-releases/TMK-RA-091226/", False)])
def test_ad_link(url, ad):
    assert bool(news._AD_LINK.search(url)) is ad


def _gem_post(sent, obj=None):
    class R:
        status_code = 200

        def json(self):
            o = obj or {"keep": True, "title": "ЦБ сохранил ключевую ставку", "text": "Ставка осталась на уровне 21 %.",
                        "why": "", "tickers": [], "topic": "rate"}
            return {"candidates": [{"content": {"parts": [{"text": json.dumps(o, ensure_ascii=False)}]}}]}

    return lambda url, **k: sent.append((url, k["headers"])) or R()


def test_collect_gemini_summary_and_key_never_leaks(monkeypatch, tmp_path, capsys):
    sent = []
    monkeypatch.setenv("GEMINI_API_KEY", "gem-secret")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "ant-secret")
    monkeypatch.setattr(news_editor.requests, "post", _gem_post(sent))
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [])
    assert code == 0 and len(sent) == 1 and "googleapis" in sent[0][0] and "gem-secret" not in sent[0][0]
    assert _read(out)["items"][0]["edited"] is True
    captured = capsys.readouterr()
    assert "Редактор (gemini)" in captured.out and "отредактировано 1" in captured.out
    blob = captured.out + captured.err + out.read_text(encoding="utf-8")
    assert "gem-secret" not in blob and "ant-secret" not in blob


def test_collect_no_key_is_fallback_and_gemini_no_llm_flag(monkeypatch, tmp_path, capsys):
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [])
    assert code == 0 and "модели нет, файл не изменён" in capsys.readouterr().out and not out.exists()
    monkeypatch.setenv("GEMINI_API_KEY", "gem-secret")       # post() подменён на pytest.fail
    assert collect_news.main(["--out", str(out), "--no-llm"]) == 0
    assert "модели нет, файл не изменён" in capsys.readouterr().out


def test_collect_no_llm_filters_old_junk_but_does_not_merge_or_publish(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(news, "fetch_markettwits", lambda *a: [])
    t0 = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=2)

    def rec(i, title, h=0, **kw):
        return _edited_rec(i, title, time=(t0 + dt.timedelta(minutes=h)).isoformat(), edited=False, **kw)
    oils = ["Нефть Brent подешевела на фоне данных по запасам", "Нефть Urals торгуется ниже потолка цен"]
    prev = {"items": [rec("ad", "Скачайте приложение СберБанк Онлайн, кэшбэк", tickers=["SBER"]),
                      rec("ok", "Сбербанк рекомендовал дивиденды", tickers=["SBER"]),
                      rec("o1", oils[0], 1), rec("o2", oils[1], 2), _edited_rec("good", "Уже отредактировано")], "seen": {}}
    out = tmp_path / "news.json"
    out.write_text(json.dumps(prev), encoding="utf-8")
    assert collect_news.main(["--out", str(out), "--no-llm"]) == 0
    data = _read(out)
    assert _ids(data["items"]) == ["good"], "публикуются только edited; нефтяные старые больше не склеиваются"
    assert sorted(_ids(data["pending"])) == ["o1", "o2", "ok"]
    assert data["seen"] == {"ad": "dropped"}
    assert "отсеяно фильтром 1 (реклама 1)" in capsys.readouterr().out


# ---------------------------------------------------------------- collect_news: Банк России, очередь, переобработка

def test_collect_cbr_not_requested_and_old_cbr_records_removed(monkeypatch, tmp_path):
    assert collect_news.PUBLISH_CBR is False and collect_news.PENDING_MAX == 300
    cbr_old = _edited_rec("cbr-1", "О ключевой ставке", source="Банк России", url="https://cbr.ru/x")
    cbr_pending = {**_fresh("cbr-2", "Старая публикация ЦБ"), "source": "Банк России"}
    keep = _edited_rec("mt-0", "Прежняя запись")
    prev = json.dumps({"items": [cbr_old, keep], "pending": [cbr_pending]})
    code, out = _run(monkeypatch, tmp_path, lambda *a: [], lambda: pytest.fail("Банк России не запрашивается"), prev)
    data = _read(out)
    assert code == 0 and _ids(data["items"]) == ["mt-0"] and data["pending"] == []


def test_collect_no_key_publishes_nothing_new(monkeypatch, tmp_path, capsys):
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [])
    assert code == 0 and not out.exists()
    assert "::warning::Редактор: модели нет, файл не изменён" in capsys.readouterr().out


def test_collect_no_model_empty_items_keeps_previous_file_byte_for_byte(monkeypatch, tmp_path, capsys):
    legacy = {**_fresh("mt-5", "старая запись без модели"), "source": "MarketTwits"}
    prev = json.dumps({"items": [legacy], "pending": [], "seen": {"a": "kept"}}, indent=2)
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [], prev)
    assert code == 0 and out.read_text(encoding="utf-8") == prev
    assert "::warning::Редактор: модели нет, файл не изменён" in capsys.readouterr().out
    assert [p.name for p in tmp_path.iterdir()] == ["news.json"]


def test_collect_no_model_with_previous_edited_records_writes_file(monkeypatch, tmp_path, capsys):
    kept = _edited_rec("mt-0", "прежняя запись", source="MarketTwits", url="https://t.me/markettwits/0")
    legacy = {**_fresh("mt-5", "старая запись без модели"), "source": "MarketTwits"}
    prev = json.dumps({"items": [kept, legacy], "pending": [], "seen": {}})
    code, out = _run(monkeypatch, tmp_path, lambda *a: [], lambda: [], prev)
    data = _read(out)
    assert code == 0 and _ids(data["items"]) == ["mt-0"] and _ids(data["pending"]) == ["mt-5"]
    assert "модели нет" not in capsys.readouterr().out


def test_collect_final_file_has_pending_and_seen_and_reprocesses_old(monkeypatch, tmp_path):
    _model(monkeypatch)
    old = {**_fresh("mt-7", "• старый пункт про ставку 21 %"), "source": "MarketTwits", "tickers": [], "topic": "market"}
    pend = {**_fresh("mt-8", "ЦБ сохранил ключевую ставку на уровне 21 %"), "tickers": [], "topic": "market"}
    prev = json.dumps({"items": [old], "pending": [pend], "seen": {"zzz": "kept", "bad": 5}})
    code, out = _run(monkeypatch, tmp_path, lambda *a: [_mt(1, "ЦБ сохранил ключевую ставку на уровне 21 %")], lambda: [], prev)
    data = _read(out)
    assert code == 0 and set(data) == {"updated", "items", "pending", "seen"}
    assert sorted(_ids(data["items"])) == ["mt-1", "mt-7", "mt-8"] and all(i["edited"] for i in data["items"])
    assert data["pending"] == []
    assert data["seen"]["zzz"] == "kept" and "bad" not in data["seen"] and data["seen"]["mt-7"] == "kept"


def _pend(i, title, hours, **kw):
    return {**_item(f"mt-{i}", title, hours, dt.datetime.now(dt.timezone.utc)), "tickers": [], "topic": "market", **kw}


def test_collect_pending_capped_oldest_dropped_and_reported(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(collect_news, "PENDING_MAX", 2)
    pend = [_pend(i, f"Запись номер {i}", i) for i in range(1, 5)]
    prev = json.dumps({"items": [_edited_rec("keep", "Прежняя")], "pending": pend})
    code, out = _run(monkeypatch, tmp_path, lambda *a: [], lambda: [], prev)
    assert code == 0 and _ids(_read(out)["pending"]) == ["mt-1", "mt-2"], "остались самые свежие"
    assert "усечено pending 2" in capsys.readouterr().out


def test_collect_pending_expired_records_not_queued(monkeypatch, tmp_path):
    day = 24
    pend = [_pend(1, "Общая свежая", 13 * day), _pend(2, "Общая старая", 15 * day),
            _pend(3, "Про бумагу 60 дней", 60 * day, tickers=["SBER"]), _pend(4, "Про бумагу 100 дней", 100 * day, tickers=["SBER"])]
    prev = json.dumps({"items": [_edited_rec("keep", "Прежняя")], "pending": pend})
    code, out = _run(monkeypatch, tmp_path, lambda *a: [], lambda: [], prev)
    assert code == 0 and _ids(_read(out)["pending"]) == ["mt-1", "mt-3"]
