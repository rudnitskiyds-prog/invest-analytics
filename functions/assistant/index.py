"""Cloud Function `assistant`: POST /api/assistant через API Gateway -> Gemini (ASSISTANT_PROVIDER=gemini) или YandexGPT. Контракт — web/CONTRACT.md."""
import base64
import json
import os
import re
import time
from collections import defaultdict, deque
from pathlib import Path

import requests

import tools
from logic import (FALLBACK_SYSTEM_PROMPT, REFUSAL, BadRequest, build_messages, is_advice_request, kb_fact, label,
                   parse_request, verify_numbers)

CHAT_URL = "https://llm.api.cloud.yandex.net/foundationModels/v1/completion"
CHAT_TIMEOUT = (3, 20)  # YandexGPT: подключение, чтение
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
GEMINI_FALLBACKS = ("gemini-3.6-flash", "gemini-3.5-flash-lite")  # как в core/data/news_editor.py
GEMINI_DEFAULT = "gemini-3.8-flash"
GEMINI_BUDGET = 12.0   # с на все попытки Gemini; таймаут функции — 30 с, лимит шлюза ~35 с
YANDEX_MAX = 14.0      # потолок на YandexGPT; фактически — остаток от общего дедлайна
TOTAL_BUDGET = 27.0    # общий дедлайн от старта (запас на запуск и разбор)
# Арифметика: таймаут запроса = (connect<=3, read=left-3), то есть connect+read<=left. Gemini <=12 с, затем Yandex
# <=min(14, 27-прошло) => худший путь 12+14=26 <= 27 < 30 (таймаут функции) < ~35 (шлюз).
GEMINI_SHORT_COOLDOWN = 90.0  # с: после ReadTimeout
GEMINI_BLOCK = {"SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT"}
MAX_TOKENS = 800
MAX_TOOL_ROUNDS = 3    # сколько раз подряд модель может запросить данные, потом — итоговый ответ


def _load_overview() -> str:
    p = Path(__file__).with_name("kb") / "overview.txt"
    return p.read_text(encoding="utf-8") if p.is_file() else ""


DB = tools.load_db()  # таблицы платформы (kb/db.json, собирается при выкладке); нет файла — работаем по фактам экрана
OVERVIEW = _load_overview()


def _load_prompt() -> str:
    try:
        text = (Path(__file__).parent / "prompts" / "system.md").read_text(encoding="utf-8").strip()
        return text or FALLBACK_SYSTEM_PROMPT
    except OSError:
        return FALLBACK_SYSTEM_PROMPT


SYSTEM_PROMPT = _load_prompt()

# Состояние экземпляра функции (живёт между вызовами одного экземпляра).
_hits = defaultdict(deque)
GEMINI_COOLDOWN = 600.0  # с: после 400/403 (регион не поддерживается) или сбоя соединения Gemini не зовём
_gemini_down_until = 0.0


class Upstream(Exception):
    """Модель (Gemini/YandexGPT) недоступна или ответил ошибкой; текст — для журнала («chat: 429»), status — HTTP-код ответа."""

    def __init__(self, stage: str, reason, status: int = 0):
        super().__init__(f"{stage}: {reason}")
        self.status = status


def _tag(e: Exception, provider: str) -> str:
    """«chat: 503» -> «chat[gemini]: 503» (для журнала и detail)."""
    return str(e).replace(": ", f"[{provider}]: ", 1)


def _reason(e: Exception):
    """HTTP-код ответа YandexGPT, если он есть, иначе имя исключения."""
    code = getattr(getattr(e, "response", None), "status_code", None)
    return (code, code) if code else (type(e).__name__, 0)


def _response(status: int, payload: dict) -> dict:
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"},
        "body": json.dumps(payload, ensure_ascii=False),
    }


def _rate_limited(ip: str, now: float) -> bool:
    limit = int(os.environ.get("RATE_LIMIT_PER_MIN", "10"))
    q = _hits[ip]
    while q and now - q[0] >= 60:
        q.popleft()
    if len(q) >= limit:
        return True
    q.append(now)
    if len(_hits) > 10000:  # не копим память на долгоживущем экземпляре
        for k in [k for k, v in _hits.items() if not v or now - v[-1] >= 60]:
            del _hits[k]
    return False


def _chat_gemini(messages: list, budget: float = GEMINI_BUDGET):
    """-> текст ответа или None (блокировка по безопасности). Ключ — в заголовке, не в URL."""
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise Upstream("auth", "GEMINI_API_KEY не задан", 403)
    system = "\n\n".join(m["text"] for m in messages if m["role"] == "system")
    contents = [{"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["text"]}]}
                for m in messages if m["role"] != "system"]
    payload = {"systemInstruction": {"parts": [{"text": system}]}, "contents": contents,
               "generationConfig": {"temperature": 0.2, "maxOutputTokens": MAX_TOKENS * 4}}
    first = os.environ.get("GEMINI_MODEL") or GEMINI_DEFAULT
    deadline = time.time() + budget
    last = Upstream("chat", "no-attempt")
    for model in [first] + [m for m in GEMINI_FALLBACKS if m != first]:
        left = deadline - time.time()
        if left < 1:
            break
        try:
            r = requests.post(GEMINI_URL.format(model=model), json=payload, timeout=(min(3, left), max(left - 3, 1)),
                              headers={"x-goog-api-key": key})
            r.raise_for_status()
            data = r.json()
            if (data.get("promptFeedback") or {}).get("blockReason"):
                return None
            cand = data["candidates"][0]
            if cand.get("finishReason") in GEMINI_BLOCK:
                return None
            if cand.get("finishReason") == "MAX_TOKENS":  # обрезанный ответ не отдаём — откат на Yandex
                raise Upstream("chat", "truncated")
            text = "".join(p.get("text", "") for p in (cand.get("content") or {}).get("parts") or []).strip()
            if not text:
                raise Upstream("chat", "empty")
            return text
        except (requests.RequestException, ValueError, KeyError, IndexError, AttributeError, TypeError) as e:
            reason, status = _reason(e)
            last = Upstream("chat", reason, status)
            global _gemini_down_until
            resp_text = (getattr(getattr(e, "response", None), "text", "") or "").lower()  # не логируем
            if status == 403 or (status == 400 and any(w in resp_text for w in ("location", "not supported", "region"))) \
                    or isinstance(e, (requests.ConnectionError, requests.ConnectTimeout)):
                _gemini_down_until = time.time() + GEMINI_COOLDOWN  # регион/соединение
            elif isinstance(e, requests.ReadTimeout):
                _gemini_down_until = time.time() + GEMINI_SHORT_COOLDOWN
            if status not in (503, 429, 404):  # прочее (таймаут, 400/403, разбор) — запасные модели не помогут
                break
    raise last from None


def _chat(messages: list, context, timeout=CHAT_TIMEOUT, tool_specs=None):
    """-> (текст ответа или None при фильтре содержимого, фактическая модель). Если выбранная модель недоступна
    (400/404: нет в каталоге) — откат на yandexgpt."""
    model = os.environ.get("YANDEX_MODEL") or "yandexgpt"
    try:
        return _chat_model(messages, context, timeout, model, tool_specs), model
    except Upstream as e:
        if model == "yandexgpt" or e.status not in (400, 404):  # откат только когда модели нет в каталоге
            raise
        print(_tag(e, f"yandex:{model}") + " -> откат на yandexgpt")
        return _chat_model(messages, context, timeout, "yandexgpt", tool_specs), "yandexgpt"


def _chat_model(messages: list, context, timeout, model: str, tool_specs=None):
    """-> текст | None (фильтр содержимого) | список (name, arguments) — модель просит данные."""
    tok = getattr(context, "token", None)
    token = tok.get("access_token") if isinstance(tok, dict) else None
    folder = os.environ.get("YC_FOLDER_ID")
    if not token:
        raise Upstream("auth", "нет IAM-токена в context (сервисный аккаунт функции)", 403)
    if not folder:
        raise Upstream("auth", "YC_FOLDER_ID не задан", 403)
    payload = {"modelUri": f"gpt://{folder}/{model}/latest",
               "completionOptions": {"stream": False, "temperature": 0.2, "maxTokens": str(MAX_TOKENS)},
               "messages": messages}
    if tool_specs:
        payload["tools"] = tool_specs
    if model.startswith(("deepseek", "glm")):  # у этих моделей рассуждение включено по умолчанию: съедает токены и время
        payload["reasoningOptions"] = {"mode": "DISABLED"}
    try:
        r = requests.post(CHAT_URL, json=payload, timeout=timeout,
                          headers={"Authorization": f"Bearer {token}", "x-folder-id": folder})
        r.raise_for_status()
        alt = r.json()["result"]["alternatives"][0]
        if "CONTENT_FILTER" in str(alt.get("status", "")):
            return None
        calls = ((alt.get("message") or {}).get("toolCallList") or {}).get("toolCalls")
        if calls:
            return [(c["functionCall"]["name"], c["functionCall"].get("arguments") or {}) for c in calls]
        text = re.sub(r"<think>.*?</think>", "", alt["message"]["text"], flags=re.S).strip()  # рассуждения reasoning-моделей
        if not text:  # пустой ответ (например, обрезан без текста) — не отдаём пользователю как успех
            raise Upstream("chat", "empty")
        return text
    except (requests.RequestException, ValueError, KeyError, IndexError, AttributeError, TypeError) as e:
        raise Upstream("chat", *_reason(e)) from None


def _yandex_answer(messages: list, context, started: float):
    """Цикл «модель -> запрос данных -> результат -> модель». -> (текст | None, фактическая модель, текст всех результатов инструментов)."""
    specs = tools.tool_specs(DB) if DB else None
    msgs, tool_text, ymodel = list(messages), "", ""
    for _ in range(MAX_TOOL_ROUNDS + 1):
        left = min(YANDEX_MAX, TOTAL_BUDGET - (time.time() - started))
        if left < 4:
            raise Upstream("chat", "timeout")
        timeout = (min(3, max(left, 1)), max(left - 3, 1))
        # после лимита раундов — без инструментов, модель обязана ответить текстом
        use = specs if _ < MAX_TOOL_ROUNDS else None
        res, ymodel = _chat(msgs, context, timeout, use)
        if not isinstance(res, list):
            return res, ymodel, tool_text
        results = []
        for name, args in res:
            content = tools.run_tool(DB, name, args)
            tool_text += "\n" + content
            results.append({"functionResult": {"name": name, "content": content}})
        msgs.append({"role": "assistant", "toolCallList": {"toolCalls": [{"functionCall": {"name": n, "arguments": a}} for n, a in res]}})
        msgs.append({"role": "user", "toolResultList": {"toolResults": results}})
    return None, ymodel, tool_text


def _log(**fields):
    # Только маршрут, длины, код и время — без текста вопроса, IP и ответа.
    print(json.dumps(fields, ensure_ascii=False))


def handler(event, context):
    started = time.time()
    route, q_len, n_facts, skipped = "", 0, 0, False

    def done(status, payload, **extra):
        _log(route=route, question_len=q_len, facts=n_facts, status=status,
             ms=int((time.time() - started) * 1000), gemini_skipped=skipped, **extra)
        return _response(status, payload)

    ip = ((event.get("requestContext") or {}).get("identity") or {}).get("sourceIp") or "unknown"
    if _rate_limited(ip, started):
        return done(429, {"error": "Слишком много вопросов подряд. Подождите минуту и попробуйте снова."})

    ctype = next((v for k, v in (event.get("headers") or {}).items() if k.lower() == "content-type"), "")
    if not str(ctype).lower().startswith("application/json"):
        # заодно защита от отправки формы с чужого сайта (браузер приложил бы сохранённый логин)
        return done(415, {"error": "Неверный формат запроса: нужен Content-Type: application/json."})

    body = event.get("body") or ""
    try:
        if event.get("isBase64Encoded"):
            body = base64.b64decode(body).decode("utf-8")
        question, screen = parse_request(body)
    except BadRequest as e:
        return done(400, {"error": str(e)})
    except (ValueError, UnicodeDecodeError):
        return done(400, {"error": "Неверный формат запроса: ожидается JSON."})

    route, q_len, n_facts = screen["route"], len(question), len(screen["facts"])
    refusal = lambda p: {"answer": REFUSAL, "facts_used": [], "unverified_numbers": [], "label": label(p), "provider": p}
    if is_advice_request(question):
        return done(200, refusal("none"), refused=True, provider="none")

    provider = os.environ.get("ASSISTANT_PROVIDER", "yandex").strip().lower()
    if os.environ.get("ALLOW_PROVIDER_OVERRIDE") == "1":  # только на время сравнения моделей (run_eval)
        hv = next((v for k, v in (event.get("headers") or {}).items() if k.lower() == "x-assistant-provider"), "")
        provider = str(hv).strip().lower() or provider
    if provider == "gemini" and not os.environ.get("GEMINI_API_KEY"):
        print("provider: yandex (нет ключа Gemini)")
        provider = "yandex"
    elif provider == "gemini" and time.time() < _gemini_down_until:
        skipped, provider = True, "yandex"  # Gemini недоступен (регион/соединение) — без траты бюджета
    elif provider != "gemini":
        if provider != "yandex":
            print(json.dumps({"provider_invalid": provider[:32]}, ensure_ascii=False))
        provider = "yandex"

    kb = (OVERVIEW + "\nТаблицы данных платформы (строки из них запрашивай инструментом query_table):\n" + tools.catalog(DB)) if DB else ""
    messages = build_messages(SYSTEM_PROMPT, question, screen, kb)
    tool_text = ""
    used, fallback, answer, err, ymodel = provider, False, None, None, ""
    if provider == "gemini":
        try:
            answer = _chat_gemini(messages, min(GEMINI_BUDGET, TOTAL_BUDGET - (time.time() - started)))
            if answer is None:  # блокировка по безопасности: сначала пробуем Yandex, отказ — только если он тоже откажет
                used, fallback = "yandex", True
        except Upstream as e:
            err, used, fallback = e, "yandex", True
            print(_tag(e, "gemini"))
    if used == "yandex":
        left = min(YANDEX_MAX, TOTAL_BUDGET - (time.time() - started))
        try:
            answer, ymodel, tool_text = _yandex_answer(messages, context, started)
            err = None
        except Upstream as e:
            text = ("Нет доступа к ассистенту (настройка доступа)." if e.status in (401, 403)
                    else "Лимит запросов ассистента, попробуйте позже." if e.status == 429
                    else "Ассистент временно недоступен. Попробуйте позже.")
            # detail — провайдер, шаг и код/имя ошибки («chat[yandex]: 429»), без секретов
            detail = _tag(e, "yandex") + (f" (после {_tag(err, 'gemini')})" if err else "")
            return done(502, {"error": text, "detail": detail}, upstream=detail, provider="yandex", fallback=fallback)
    if answer is None:  # блокировка по безопасности / CONTENT_FILTER
        return done(200, refusal(used), refused=True, content_filter=True, provider=used, fallback=fallback)

    facts_used, unverified = verify_numbers(answer, screen["facts"] + ([kb_fact(OVERVIEW + tool_text)] if tool_text or OVERVIEW else []), question)
    return done(200, {"answer": answer, "facts_used": facts_used, "unverified_numbers": unverified,
                      "label": label(used, ymodel), "provider": used},
                answer_len=len(answer), unverified=len(unverified), provider=used, fallback=fallback)
