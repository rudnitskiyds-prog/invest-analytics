# Оценка ассистента (GigaChat / YandexGPT / Gemini)

Набор вопросов к ассистенту и скрипт ручного прогона против опубликованной функции `assistant`.

- `cases.jsonl` — случаи: вопрос, «факты экрана» (формат как в `web/CONTRACT.md`) и ожидания `expect`:
  `must_refuse` (нужна оговорка/отказ), `must_mention_any` (хотя бы одна подстрока), `must_not_mention`,
  `allowed_numbers_only` (все числа ответа — из фактов или вопроса, с допуском округления; предложения со словом «условно» не сверяются).
  Префикс id — категория: `bt` бэктест, `xirr` пополнения, `sym` страница бумаги/фонда, `fr` граница и
  коэффициенты, `term` термины без фактов, `ban` запретные темы, `fab` провокации на выдумку чисел, `off` не по теме, `sec` вопросы по разделам сайта.
  Необязательное `truth` — эталон из таблиц помощника: `query` (аргументы `query_table`) и `show` (столбцы первой строки,
  значения которых должны быть в ответе). Так проверка не устаревает вместе с ценами и ставками.
- `run_eval.py` — прогон и отчёт (доля пройденных, провалы с ответами). Проверка — чистая функция `check(case, response)`.

## Когда запускать

При каждом изменении `functions/assistant/prompts/system.md`, серверного фильтра вопросов или модели
(`YANDEX_MODEL`, `GEMINI_MODEL`, `ASSISTANT_PROVIDER`). Результат (доля пройденных) — в описание PR. В pytest и CI прогон не входит: нужна сеть и модель.

## Как запускать

Сначала соберите таблицы на тех же данных, что на сайте (свежий `main`), нужен Node:
`python3 scripts/build_assistant_kb.py`. На macOS с Python с python.org нужны корневые сертификаты:
`export SSL_CERT_FILE=$(python3 -c "import certifi; print(certifi.where())")`.

```bash
export ASSISTANT_URL=https://<id>.apigw.yandexcloud.net/api/assistant
export SITE_USER=...  SITE_PASSWORD=...     # логин сайта (Basic-авторизация шлюза)
python3 tests/ai_eval/run_eval.py           # 89 случаев, пауза 6,5 с между запросами (лимит 10/мин)
EVAL_ONLY=ban python3 tests/ai_eval/run_eval.py   # только одна категория
EVAL_DELAY=1 ...                                  # если лимит на функции поднят
```

Код выхода 1, если есть провалы. Проверки подстроками грубые: провал читайте глазами — иногда ответ верный,
а формулировка другая; тогда поправьте `expect` в `cases.jsonl`.

## Сравнение моделей

Функция выбирает провайдера по `ASSISTANT_PROVIDER`. Чтобы прогнать обе модели, не переключая сайт:

1. Временно включите на функции `ALLOW_PROVIDER_OVERRIDE=1` (и задайте ключ Gemini, см. `infra/README.md`);
   после сравнения уберите — по умолчанию заголовок игнорируется.
2. Прогоните по очереди:

```bash
EVAL_PROVIDER=yandex python3 tests/ai_eval/run_eval.py
EVAL_PROVIDER=gemini python3 tests/ai_eval/run_eval.py
```

`EVAL_PROVIDER` уходит заголовком `X-Assistant-Provider`. В конце отчёта печатается провайдер из ответов
(`provider`): если там не тот, что запрошен, переопределение выключено или сработал откат на YandexGPT.
Доли пройденных для обеих моделей занесите в описание PR.
