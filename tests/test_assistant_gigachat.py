"""Провайдер GigaChat в functions/assistant/index.py: токен, инструменты, запасные модели, откат на Yandex. Сеть подменена."""
from __future__ import annotations

import json

import pytest

from .test_assistant_function import FakeResp, _call, _event, _ok, index, logic, requests

KEY = "GIGA-SECRET-123"


def _g(text="Ответ ГигаЧата.", finish="stop", **msg):
    return FakeResp(200, {"choices": [{"message": {"role": "assistant", "content": text, **msg}, "finish_reason": finish}]})


def _fn(args, sid="state-1"):
    return _g("", "function_call", function_call={"name": "query_table", "arguments": args}, functions_state_id=sid)


class Net:
    def __init__(self):
        self.giga, self.yandex, self.calls = [], [], []

    def __call__(self, url, **kw):
        self.calls.append((url, json.loads(json.dumps(kw.get("json"))), kw))
        if url == index.GIGA_OAUTH_URL:
            return FakeResp(200, {"access_token": "tok", "expires_at": (index.time.time() + 1800) * 1000})
        q, default = (self.yandex, _ok("Ответ Яндекса.")) if url == index.CHAT_URL else (self.giga, _g())
        r = q.pop(0) if q else default
        if isinstance(r, Exception):
            raise r
        return r

    def to(self, url):
        return [c for c in self.calls if c[0] == url]


@pytest.fixture
def net(monkeypatch):
    for v in ("GIGACHAT_MODEL", "GIGACHAT_SCOPE", "ALLOW_PROVIDER_OVERRIDE", "RATE_LIMIT_PER_MIN", "YANDEX_MODEL"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv("ASSISTANT_PROVIDER", "gigachat")
    monkeypatch.setenv("GIGACHAT_AUTH_KEY", KEY)
    monkeypatch.setenv("YC_FOLDER_ID", "b1gfolder")
    monkeypatch.setattr(index, "_giga_down_until", 0)
    monkeypatch.setattr(index, "_giga_token", {"value": None, "expires_at": 0.0})
    monkeypatch.setattr(index, "DB", {"funds": {"title": "Фонды", "cols": ["ticker", "fee"], "rows": [["AAA", 0.35], ["BBB", 0.9]]}})
    index._hits.clear()
    n = Net()
    monkeypatch.setattr(index.requests, "post", n)
    yield n
    index._hits.clear()


def test_answer_without_yandex_and_token_cached(net, capsys):
    for _ in range(2):
        status, data, _r = _call(_event())
        assert status == 200 and data["provider"] == "gigachat" and data["label"] == logic.label("gigachat")
        assert "GigaChat" in data["label"] and data["answer"] == "Ответ ГигаЧата."
    assert len(net.to(index.GIGA_OAUTH_URL)) == 1 and not net.to(index.CHAT_URL)
    body = net.to(index.GIGA_CHAT_URL)[0][1]
    assert body["model"] == "GigaChat-3-Ultra" and [m["role"] for m in body["messages"]] == ["system", "user"]
    assert KEY not in capsys.readouterr().out


def test_tool_call_roundtrip(net):
    net.giga = [_fn({"table": "funds", "sort_by": "fee", "limit": 1}), _g("Самая низкая комиссия 0,35 % у AAA.")]
    status, data, _ = _call(_event())
    assert status == 200 and data["provider"] == "gigachat" and data["unverified_numbers"] == []
    first, second = (c[1] for c in net.to(index.GIGA_CHAT_URL))
    assert first["function_call"] == "auto" and first["functions"][0]["name"] == "query_table"
    call, result = second["messages"][-2:]
    assert call["functions_state_id"] == "state-1" and call["function_call"]["arguments"]["table"] == "funds"
    assert result["role"] == "function" and result["name"] == "query_table"
    assert "AAA|0.35" in json.loads(result["content"])["result"]


def test_last_round_has_no_functions(net):
    net.giga = [_fn({"table": "funds"}, f"s{i}") for i in range(index.MAX_TOOL_ROUNDS)] + [_g()]
    status, data, _ = _call(_event())
    last = net.to(index.GIGA_CHAT_URL)[-1][1]
    assert status == 200 and data["provider"] == "gigachat"
    assert "functions" not in last and last["function_call"] == "none"
    assert [m["functions_state_id"] for m in last["messages"] if "functions_state_id" in m] == ["s0", "s1", "s2"]


def test_exhausted_package_uses_next_model(net):
    net.giga = [FakeResp(402, {}), FakeResp(402, {}), _g("Из третьей.")]
    status, data, _ = _call(_event())
    assert data["answer"] == "Из третьей." and data["provider"] == "gigachat"
    assert [c[1]["model"] for c in net.to(index.GIGA_CHAT_URL)] == list(index.GIGA_MODELS[:3])


def test_expired_token_is_refreshed(net):
    net.giga = [FakeResp(401, {}), _g()]
    status, data, _ = _call(_event())
    assert data["provider"] == "gigachat" and len(net.to(index.GIGA_OAUTH_URL)) == 2


@pytest.mark.parametrize("bad", [FakeResp(429, {}), FakeResp(500, {}), FakeResp(200, {}), _g(""), _g("Обрыв", "length"), _g("", "blacklist"),
                                 requests.ReadTimeout(), requests.ConnectionError()])
def test_failure_falls_back_to_yandex(net, bad):
    net.giga = [bad]
    status, data, _ = _call(_event())
    assert status == 200 and data["answer"] == "Ответ Яндекса." and data["provider"] == "yandex"


def test_all_packages_exhausted_goes_to_yandex(net):
    net.giga = [FakeResp(402, {})] * 4
    assert _call(_event())[1]["provider"] == "yandex"


@pytest.mark.parametrize("err, pause", [(requests.ReadTimeout(), 90), (requests.ConnectionError(), 600)])
def test_pause_after_network_failure(net, err, pause):
    net.giga = [err]
    _call(_event())
    assert index._giga_down_until - index.time.time() == pytest.approx(pause, abs=5)
    n = len(net.to(index.GIGA_CHAT_URL))
    assert _call(_event())[1]["provider"] == "yandex" and len(net.to(index.GIGA_CHAT_URL)) == n


def test_no_key_goes_to_yandex(net, monkeypatch):
    monkeypatch.delenv("GIGACHAT_AUTH_KEY")
    assert _call(_event())[1]["provider"] == "yandex" and not net.to(index.GIGA_OAUTH_URL)


def test_both_down_detail_names_both(net):
    net.giga, net.yandex = [FakeResp(500, {})], [FakeResp(500, {})]
    status, data, _ = _call(_event())
    assert status == 502 and data["detail"] == "chat[yandex]: 500 (после chat[gigachat]: 500)"
