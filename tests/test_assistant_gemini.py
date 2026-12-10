"""Провайдер Gemini в functions/assistant/index.py: конвертация ролей, запасные модели, откат на Yandex, предохранитель, бюджет. Сеть подменена."""
from __future__ import annotations

import json
import types

import pytest

from .test_assistant_function import (FACTS, FakeContext, FakeResp, _call, _event, _ok, index, logic, requests)

KEY = "GKEY-SECRET-123"


def _g(text="Ответ Gemini.", **cand):
    return FakeResp(200, {"candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": "STOP", **cand}]})


class Router:
    """requests.post: Gemini и Yandex отдельными очередями ответов."""

    def __init__(self):
        self.gemini, self.yandex, self.calls = [], [], []

    def __call__(self, url, **kw):
        self.calls.append({"url": url, **kw})
        q = self.yandex if url == index.CHAT_URL else self.gemini
        assert url == index.CHAT_URL or url.startswith("https://generativelanguage.googleapis.com/"), url
        r = q.pop(0) if q else (_ok() if q is self.yandex else _g())
        if isinstance(r, Exception):
            raise r
        return r

    def g_calls(self):
        return [c for c in self.calls if c["url"] != index.CHAT_URL]

    def y_calls(self):
        return [c for c in self.calls if c["url"] == index.CHAT_URL]


@pytest.fixture
def net(monkeypatch):
    for v in ("ASSISTANT_PROVIDER", "GEMINI_API_KEY", "ALLOW_PROVIDER_OVERRIDE", "GEMINI_MODEL", "RATE_LIMIT_PER_MIN"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv("YC_FOLDER_ID", "b1gfolder")
    monkeypatch.setattr(index, "_gemini_down_until", 0)
    index._hits.clear()
    r = Router()
    monkeypatch.setattr(index.requests, "post", r)
    yield r
    index._hits.clear()


@pytest.fixture
def gem(net, monkeypatch):
    monkeypatch.setenv("ASSISTANT_PROVIDER", "gemini")
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    return net


def _log(capsys):
    return json.loads(capsys.readouterr().out.strip().splitlines()[-1])


# ------------------------------------------------------------ запрос к Gemini
def test_role_conversion(gem):
    msgs = [{"role": "system", "text": "S1"}, {"role": "system", "text": "S2"}, {"role": "user", "text": "u"},
            {"role": "assistant", "text": "a"}, {"role": "user", "text": "u2"}]
    assert index._chat_gemini(msgs) == "Ответ Gemini."
    body = gem.g_calls()[0]["json"]
    assert body["systemInstruction"] == {"parts": [{"text": "S1\n\nS2"}]}
    assert [(c["role"], c["parts"][0]["text"]) for c in body["contents"]] == [("user", "u"), ("model", "a"), ("user", "u2")]


def test_request_shape_key_in_header_default_model(gem):
    status, data, _ = _call(_event())
    assert status == 200 and data["provider"] == "gemini" and data["label"] == logic.label("gemini")
    assert "Gemini" in data["label"] and data["answer"] == "Ответ Gemini."
    c = gem.g_calls()[0]
    assert c["url"] == "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent"
    assert KEY not in c["url"] and c["headers"] == {"x-goog-api-key": KEY}
    assert "thinkingConfig" not in json.dumps(c["json"]) and "thinkingConfig" not in c["json"]["generationConfig"]
    assert c["json"]["generationConfig"]["temperature"] == 0.2
    assert gem.y_calls() == []


def test_gemini_model_env(gem, monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-x")
    _call(_event())
    assert gem.g_calls()[0]["url"].endswith("/models/gemini-x:generateContent")


@pytest.mark.parametrize("code", [503, 429, 404])
def test_gemini_model_fallback_chain(gem, code):
    gem.gemini = [FakeResp(code, {}), FakeResp(code, {}), _g("Третья.")]
    status, data, _ = _call(_event())
    assert status == 200 and data["answer"] == "Третья." and data["provider"] == "gemini"
    models = [c["url"].split("/models/")[1].split(":")[0] for c in gem.g_calls()]
    assert models == ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"]
    assert index._gemini_down_until == 0, "503/429/404 паузу не ставят"


BLOCKS = [FakeResp(200, {"promptFeedback": {"blockReason": "SAFETY"}}), _g("x", finishReason="SAFETY"),
          _g("x", finishReason="BLOCKLIST"), _g("x", finishReason="PROHIBITED_CONTENT")]


@pytest.mark.parametrize("blk", range(4))
def test_gemini_block_then_yandex_answers(gem, capsys, blk):
    gem.gemini = [BLOCKS[blk]]
    gem.yandex = [_ok("Ответ Яндекса.")]
    status, data, _ = _call(_event())
    assert status == 200 and data["answer"] == "Ответ Яндекса." and data["provider"] == "yandex"
    assert data["label"] == logic.label("yandex") and len(gem.y_calls()) == 1
    assert _log(capsys)["fallback"] is True


@pytest.mark.parametrize("blk", range(4))
def test_both_block_is_refusal_with_yandex_label(gem, capsys, blk):
    gem.gemini = [BLOCKS[blk]]
    gem.yandex = [_ok("x", status="ALTERNATIVE_STATUS_CONTENT_FILTER")]
    status, data, _ = _call(_event())
    assert status == 200 and data["answer"] == logic.REFUSAL and data["provider"] == "yandex"
    assert data["label"] == logic.label("yandex")
    assert _log(capsys)["refused"] is True


def test_max_tokens_falls_back_to_yandex(gem, capsys):
    gem.gemini = [_g("Обрезанный отве", finishReason="MAX_TOKENS")]
    gem.yandex = [_ok("Полный.")]
    status, data, _ = _call(_event())
    assert status == 200 and data["answer"] == "Полный." and data["provider"] == "yandex"
    assert _log(capsys)["fallback"] is True and len(gem.g_calls()) == 1
    assert index._gemini_down_until == 0


def test_label_none():
    assert logic.label("none") == "Ответ ИИ. Не является индивидуальной инвестиционной рекомендацией."


def test_invalid_provider_logged_and_yandex(net, monkeypatch, capsys):
    monkeypatch.setenv("ASSISTANT_PROVIDER", "gpt5")
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    status, data, _ = _call(_event())
    out = capsys.readouterr().out
    assert status == 200 and data["provider"] == "yandex" and net.g_calls() == []
    assert '"provider_invalid": "gpt5"' in out


def test_popup_hint_mentions_gemini_region():
    from pathlib import Path
    js = (Path(__file__).resolve().parent.parent / "web" / "js" / "assistant.js").read_text(encoding="utf-8")
    assert "Gemini (Google; обработка за пределами РФ" in js and "YandexGPT (Yandex Cloud)" in js


def test_gemini_empty_text_falls_back(gem, capsys):
    gem.gemini = [_g("   ")]
    status, data, _ = _call(_event())
    assert status == 200 and data["provider"] == "yandex"
    assert _log(capsys)["fallback"] is True


def test_gemini_empty_text_raises_empty(gem):
    gem.gemini = [_g("")]
    with pytest.raises(index.Upstream, match="chat: empty"):
        index._chat_gemini([{"role": "user", "text": "q"}])


# ------------------------------------------------------------ откат и выбор провайдера
def test_fallback_to_yandex(gem, capsys):
    gem.gemini = [FakeResp(500, {})]
    gem.yandex = [_ok("Яндекс.")]
    status, data, _ = _call(_event())
    assert status == 200 and data["answer"] == "Яндекс." and data["provider"] == "yandex"
    assert data["label"] == logic.label("yandex") and "YandexGPT" in data["label"]
    log = _log(capsys)
    assert log["fallback"] is True and log["provider"] == "yandex" and log["gemini_skipped"] is False


def test_both_down_detail(gem):
    gem.gemini = [FakeResp(500, {})]
    gem.yandex = [FakeResp(429, {})]
    status, data, _ = _call(_event())
    assert status == 502 and data["detail"] == "chat[yandex]: 429 (после chat[gemini]: 500)"
    assert "Лимит" in data["error"] and "gemini" not in data["error"].lower()


def test_gemini_without_key_goes_to_yandex(net, monkeypatch, capsys):
    monkeypatch.setenv("ASSISTANT_PROVIDER", "gemini")
    status, data, _ = _call(_event())
    assert status == 200 and data["provider"] == "yandex" and net.g_calls() == []
    log = _log(capsys)
    assert log["fallback"] is False and log["gemini_skipped"] is False


def test_default_provider_never_calls_gemini(net, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    status, data, _ = _call(_event())
    assert status == 200 and data["provider"] == "yandex" and net.g_calls() == []


def _with_header(val):
    ev = _event()
    ev["headers"]["X-Assistant-Provider"] = val
    return ev


def test_override_header_allowed(net, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    monkeypatch.setenv("ALLOW_PROVIDER_OVERRIDE", "1")
    assert _call(_with_header("gemini"))[1]["provider"] == "gemini"
    monkeypatch.setenv("ASSISTANT_PROVIDER", "gemini")
    index._hits.clear()
    assert _call(_with_header("yandex"))[1]["provider"] == "yandex"


def test_override_header_ignored_without_flag(net, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    assert _call(_with_header("gemini"))[1]["provider"] == "yandex" and net.g_calls() == []
    monkeypatch.setenv("ALLOW_PROVIDER_OVERRIDE", "0")
    assert _call(_with_header("gemini"))[1]["provider"] == "yandex" and net.g_calls() == []


def test_advice_refusal_has_provider(gem):
    _, data, _ = _call(_event(json.dumps({"question": "Что купить?"})))
    assert data["provider"] == "none" and data["label"] == logic.label("none") and gem.calls == []


# ------------------------------------------------------------ предохранитель
def _r(code, text=""):
    r = FakeResp(code, {})
    r.text = text
    return r


@pytest.mark.parametrize("err", [_r(403), _r(400, "User location is not supported for the API use"),
                                 _r(400, "Region blocked"), requests.ConnectionError("x"),
                                 requests.ConnectTimeout("x")])
def test_cooldown_set_600(gem, err):
    gem.gemini = [err]
    status, data, _ = _call(_event())
    assert status == 200 and data["provider"] == "yandex"
    assert 0 < index._gemini_down_until - __import__("time").time() <= index.GEMINI_COOLDOWN
    assert index._gemini_down_until - __import__("time").time() > 590


def test_read_timeout_cooldown_90(gem):
    gem.gemini = [requests.ReadTimeout("x")]
    assert _call(_event())[1]["provider"] == "yandex"
    left = index._gemini_down_until - __import__("time").time()
    assert index.GEMINI_SHORT_COOLDOWN == 90.0 and 85 < left <= 90


@pytest.mark.parametrize("err", [_r(400, "API key not valid"), _r(400), FakeResp(500, {}), FakeResp(502, {}),
                                 FakeResp(503, {}), FakeResp(200, ValueError("bad json"))])
def test_no_cooldown_for_bad_key_and_5xx(gem, err):
    gem.gemini = [err] * 3
    assert _call(_event())[1]["provider"] == "yandex"
    assert index._gemini_down_until == 0


def test_cooldown_skips_then_single_probe(gem, monkeypatch, capsys):
    now = [1000.0]
    monkeypatch.setattr(index, "time", types.SimpleNamespace(time=lambda: now[0]))
    gem.gemini = [FakeResp(403, {})]
    _call(_event())
    assert index._gemini_down_until == 1000.0 + index.GEMINI_COOLDOWN == 1600.0
    capsys.readouterr()
    now[0] = 1599.0
    status, data, _ = _call(_event())
    log = _log(capsys)
    assert data["provider"] == "yandex" and log["gemini_skipped"] is True and log["fallback"] is False
    assert len(gem.g_calls()) == 1, "во время паузы Gemini не вызывается"
    now[0] = 1600.0
    gem.gemini = [_g("Снова жив.")]
    _, data, _ = _call(_event())
    assert data["provider"] == "gemini" and len(gem.g_calls()) == 2, "после паузы — одна проба"
    assert _log(capsys)["gemini_skipped"] is False


# ------------------------------------------------------------ секреты и бюджет
def test_key_not_in_logs_or_response(gem, capsys):
    gem.gemini = [FakeResp(403, {"error": KEY}), FakeResp(500, {})]
    gem.yandex = [FakeResp(500, {})]
    _, _, r = _call(_event())
    assert KEY not in r["body"]
    index._gemini_down_until = 0
    index._hits.clear()
    gem.gemini = [_g()]
    _, _, r2 = _call(_event())
    assert KEY not in r2["body"] and KEY not in capsys.readouterr().out


def test_yandex_timeout_shrinks_with_budget(gem, monkeypatch):
    now = [0.0]
    monkeypatch.setattr(index, "time", types.SimpleNamespace(time=lambda: now[0]))

    def slow(url, **kw):
        now[0] += 20.0   # Gemini «ответил» ошибкой через 20 с (не по бюджету) — остаток под Yandex 7 с
        return FakeResp(500, {})
    gem.gemini = []
    orig = gem.__call__
    def post(url, **kw):
        if url == index.CHAT_URL:
            return orig(url, **kw)
        return slow(url, **kw)
    monkeypatch.setattr(index.requests, "post", post)
    _call(_event())
    assert gem.y_calls()[0]["timeout"] == (3, 4.0)


def test_gemini_budget_passed(gem):
    _call(_event())
    t = gem.g_calls()[0]["timeout"]
    assert t[0] <= 3 and 8 < t[1] <= index.GEMINI_BUDGET - 3
    assert index.GEMINI_BUDGET + index.YANDEX_MAX <= index.TOTAL_BUDGET + 1
