# Контракт веб-версии (web/)

Статический сайт без сборки: HTML + CSS + ES-модули JavaScript. Открывается любым статическим
сервером, выкладывается в Yandex Object Storage. Расчёты идут в браузере пользователя.

## Владение

| Путь | Владелец |
|---|---|
| `web/lib/*.js` — данные, коэффициенты, бэктест, граница Марковица, стратегии | `api` |
| `web/index.html`, `web/css/`, `web/js/`, `web/vendor/` — интерфейс | `site` |
| `tests/web/` и `tests/test_web_*.py` | `tests` |

`web/js/` импортирует только `web/lib/` и `web/vendor/`. `web/lib/` не трогает DOM и не знает
об интерфейсе: чистые функции + загрузчики данных с инъекцией `fetch` (для тестов в Node).

## Источники данных в браузере

* **ISS Мосбиржи** — напрямую из браузера (CORS разрешён, проверено 06.10.2026).
  Индексы — только через `history` (свечи многих индексов на ISS начинаются с 2016 г.):
  `https://iss.moex.com/iss/history/engines/stock/markets/index/securities/{SECID}.json?iss.meta=off&from=…&till=…&history.columns=TRADEDATE,CLOSE&start=N`,
  пагинация по блоку `history.cursor` (INDEX, TOTAL, PAGESIZE).
  Прочие бумаги (акции, паи, `GLDRUB_TOM`) — дневные свечи основного режима:
  `/iss/securities/{SECID}.json?iss.only=boards` → строка с `is_primary=1` → engine/market/boardid →
  `/iss/engines/{e}/markets/{m}/boards/{b}/securities/{SECID}/candles.json?interval=24&from=&till=&start=N`
  (страницы по 500 строк, без cursor).
* **Банк России** — у cbr.ru нет CORS. Ряды берутся из файлов сборщика `public/data/*.json`
  (`cbr_gold`, `ruonia_index`, `ruonia_rate`, `key_rate`; безрисковая ставка `risk_free` — по данным ISS,
  но тоже файлом сборщика), формат:
  `{"id","title","unit","source","updated","first","last","data":[["YYYY-MM-DD", value], …]}`.
  Базовый путь — `DATA_BASE` из `web/js/config.js` (по умолчанию `"../public/data/"`; при выкладке
  подменяется).
* **Демо-режим** `?demo=1` (только локально, при запуске сервера из корня репозитория): месячные
  ряды из `../tests/fixtures/iss_monthly.csv`, `cbr_monthly.csv`, `iss_monthly_extra.csv`.
  Котировки Мосбиржи в `web/` не коммитим (инвариант 4 CLAUDE.md).

## Типы

```js
/** @typedef {{dates: string[], values: number[]}} Series   // даты "YYYY-MM-DD" по возрастанию */
/** @typedef {{dates: string[], cols: Object<string, number[]>}} Frame  // общий календарь */
```
Доли и доходности — **в долях** (0.123 = 12,3 %). Ставки годовые в долях.

## web/lib/data.js  (`api`)

```js
export const CATALOG                       // [{key, name, assetClass, source:'iss'|'cbr'|'chain', etf}]
                                           // ключи как в core/data/universe.py: MCFTR, IMOEX, MEBCTR,
                                           // IRDIVTR, MOEXEU, MEEUTR, RGBITR, RUGBITR1Y, RUGBITR5+, RUGBITR10Y,
                                           // RUCBITR, RUCBTRNS, CORP_CHAIN, GOLD_CBR, GLDRUB_TOM, RUONIA
export async function fetchIssIndex(secid, from, till, {fetchImpl}={}) -> Series
export async function fetchIssSecurity(secid, from, till, {fetchImpl}={}) -> Series   // close
export async function loadCbrFile(id, {base, fetchImpl}={}) -> {meta, series: Series}
export function chain(oldS, newS, switchDate) -> Series          // как universe.chain
export async function loadAsset(key, from, till, {fetchImpl, dataBase, demo}={}) -> Series
                                           // GOLD_CBR -> cbr_gold, RUONIA -> ruonia_index,
                                           // CORP_CHAIN -> chain(RUCBITR, RUCBTRNS, '2018-12-29'),
                                           // индексы каталога -> fetchIssIndex, прочее -> fetchIssSecurity
export async function loadDemoFrame({base='../tests/fixtures/', fetchImpl}={}) -> Frame  // месячные фикстуры
export function alignFrame(seriesByKey, {mode='common'}={}) -> Frame
                                           // объединённый календарь, ffill; 'common' — обрезка
                                           // до даты, когда есть все ряды
export function resample(frameOrSeries, freq) -> same type   // 'D' | 'W' | 'M' | 'Q' | 'A': последнее значение периода
export function sliceFrame(frame, from, till) -> Frame
// безрисковая ставка (как core/data/risk_free.py)
export async function loadRiskFree({base, fetchImpl}={}) -> {meta, series: Series}   // risk_free.json
export async function riskFreeSeries(start=null, end=null, {base, fetchImpl}={}) -> Series
       // годовые ставки в ДОЛЯХ по датам публикации на [start, end] — rf для computeAll/metricsTable;
       // если start не дата публикации — первой точкой ставится start со ставкой, действовавшей на него
       // (раньше 30.12.2002 — первое значение)
export async function riskFreeMean(start=null, end=null, {base, fetchImpl}={}) -> number
       // средняя по календарным дням (доля) — скаляр rf для границы Марковица и CML
export function rateSlice(rate, start, end) -> Series, timeMean(rate, start, end) -> number   // чистые помощники
```
Кэш ответов — в памяти (Map) на время сессии.

### Безрисковая ставка: `public/data/risk_free.json`

Константы 7,86 % больше нет. Rf — ряд: доходность к погашению индекса коротких ОФЗ RUGBITR1Y (ISS, поле
`YIELD` истории индекса), до первой даты RUGBITR1Y (`splice_date` = 2011-01-11) — RGBEY, эффективная
доходность всего рынка ОФЗ ММВБ (ISS engine `state`, market `index`, режим GNDX, поле `CLOSE`) без поправки
на спред; до 30.12.2002 — первое известное значение. Нулевые значения RGBEY (сбои архива) отброшены.
Файл — общий формат сборщика, `unit: "доля годовых"` (значения / 100, 4 знака), плюс:
```json
{"id":"risk_free", "unit":"доля годовых", "first":"2002-12-30", "last":"…", "splice_date":"2011-01-11",
 "sources":[{"id":"RGBEY","from":"2002-12-30","till":"2010-12-30", …}, {"id":"RUGBITR1Y","from":"2011-01-11", …}],
 "data":[["2002-12-30",0.1359], …]}
```
Ряд ставок в `metrics.js`/`metrics.py` выравнивается на даты доходностей по **началу периода**
(`periodStarts`: для i ≥ 1 — предыдущая дата, для первой — на один шаг раньше): берётся последняя
публикация ≤ начала периода. `annualRf` (M², Мартин) — среднее значений переданного ряда, поэтому
передавайте ряд за окно расчёта. Python: `core.data.risk_free.rate_series / mean_rate / describe / current`.

## web/lib/metrics.js  (`api`)

Порт `core/analytics/metrics.py` **с теми же конвенциями** (результат на одинаковых входах совпадает
с Python до 1e-9; асимметрия/эксцесс — как pandas `.skew()`/`.kurt()`; перцентили — линейная
интерполяция как numpy):
```js
export const PERIODS = {D:252, W:52, M:12, Q:4, A:1}
export function toReturns(values) -> number[]
export function totalReturn(s), cagr(s), maxDrawdown(s), drawdownSeries(s) -> Series, calmar(s)
export function perPeriodRate(rf, n, dates=null), periodStarts(dates)   // ставка за период; ряд — на начало периода
export function volatility(r, n), sharpe(r, rf, n), downsideDeviation(r, mar, n), sortino(r, rf, n)
export function beta(r, rm), correlation(r, rm), jensenAlpha(r, rm, rf, n), treynor(r, rm, rf, n)
export function trackingError(r, rm, n), informationRatio(r, rm, n), omega(r, threshold, n), schwager(r)
export function summers(r, rm, rf = 0, n, annReturn)   // Rf + (Rp−Rf)·LPMm/LPMp, годовая доля; NaN — нет дат / LPMp = 0
export function rollingSummers(series, benchmark, rf = 0, freq = "M", window = год) -> Series   // по ценам, только полные окна
export function varHistoric(r, level=0.95), cvarHistoric(r, level=0.95)
export function computeAll(series, benchmark|null, rf, freq='M') -> MetricsReport
       // ключи как MetricsReport в Python: start, end, periods_per_year, total_return, cagr, volatility,
       // max_drawdown, sharpe, sortino, calmar, omega, schwager, var_95, cvar_95, skew, kurtosis,
       // positive_share, best_period, worst_period, days_to_recover, beta, alpha, treynor, m2,
       // tracking_error, information_ratio, summers, correlation, r_squared, up_capture, down_capture
       // (без бенчмарка последние — NaN)
export const LABELS_RU, PERCENT_FIELDS     // как в Python, порядок строк таблицы = порядок LABELS_RU
export function annualReturns(seriesOrFrame) -> {years, values} | {years, cols}  // по календарным годам, база 1-го года — первая точка (расчёт годовых доходностей в tests/web/make_reference.py)
export function rebase(seriesOrFrame, base=100) -> same type  // / первое конечное значение × base; ведущие NaN остаются NaN
```
Ряды разных активов выравниваются по общим датам (inner join), как `pd.concat(join='inner')`.

## web/lib/backtest.js  (`api`)

Порт `core/analytics/backtest.py`, та же семантика (ребалансировка в последний торговый день периода,
коридор, комиссия, пополнения, НДФЛ):
```js
export const REBAL_LABELS
export function runBacktest(frame, {weights, initial=1e6, rebalance='A', band=null, commission=0,
                                    contribution=0, contributionFreq='M', taxRate=0, start, end})
  -> {equity: Series, twr: Series, invested: Series, weights: Frame, trades: [{date, asset, amount, reason}],
      rebalanceDates: string[], costs, taxes, turnover}
```
`twr` — доходность без влияния пополнений (`twr_series` в Python): `r_t = (V_t − C_t) / V_{t−1} − 1`, `C_t` —
пополнение в дату t.

## web/lib/frontier.js  (`api`)

Без scipy: ограничения `Σw=1`, `wMin ≤ w ≤ wMax`. Любой корректный метод (проекция на «урезанный
симплекс» + градиентный спуск / активные множества). Точность весов портфелей мин. дисперсии и
макс. Шарпа — до 1e-3 от Python (`core/analytics/frontier.py`) на тех же входах.
```js
export function estimateInputs(frame, {freq='M', rf=0, muMethod='arith'}={}) -> {assets, mu, cov, rf}
export function efficientFrontier(inputs, {nPoints=40, wMin=0, wMax=1, nRandom=4000, seed=42}={})
  -> {frontier: [{ret, vol, sharpe, w}], random: [{ret, vol, sharpe}],
      minVar: {ret, vol, sharpe, w}, maxSharpe: {ret, vol, sharpe, w},
      assets: [{key, ret, vol, sharpe}]}
export const portfolioPoint(w, inputs) -> {ret, vol, sharpe}   // для паритета риска и макс. диверсификации
export function riskParity(cov) -> number[]            // равные вклады в риск, Σ=1, все > 0; нулевая дисперсия — Error
export function maxDiversification(cov) -> number[]    // макс. (w·σ)/sqrt(wᵀΣw), Σ=1, ≥ 0
export function riskContributions(cov, w) -> number[]  // доли вклада в дисперсию, Σ=1
export function diversificationRatio(cov, w) -> number
export function correlations(frame, {freq='M'}={}) -> {keys, matrix, nObs, from, to, avg,
  minPair: {a, b, value}, maxPair: {a, b, value}}      // < 2 активов или < 3 доходностей — Error
// Python: risk_parity, max_diversification, risk_contributions, diversification_ratio, correlations(df, freq='M')
```

## web/lib/strategies.js  (`api`)

`STRATEGIES` и `BENCHMARKS` — те же составы, что в `core/analytics/strategies.py`.

## Интерфейс (`site`)

Одна страница, вкладки: **Бэктест**, **Граница Марковица**, **Коэффициенты бумаги** (тикер/индекс
против бенчмарка), **Методика**. Параметры: безрисковая ставка (ряд доходности коротких ОФЗ за период — `riskFreeSeries`), бенчмарк
(MCFTR), частота метрик (M). Состояние — в URL-параметрах (можно поделиться ссылкой).
Графики — библиотека в `web/vendor/` (не CDN: внешние CDN в России работают нестабильно).

## Проверка

`tests/web/*.test.mjs` (node:test) прогоняются из pytest-обёртки `tests/test_web_engine.py`, чтобы
`pytest -q` покрывал и JS. Эталоны: результаты Python
на тех же фикстурах.

---

# Этап 1: многостраничный сайт и страница бумаги (контракт api ↔ site)

Ориентир — блоки страницы бумаги PortfoliosLab (`docs/STRUCTURE.md`, п. 2), данные только российские.
Маршрутизация — по hash (статический хостинг без настроек сервера): `#/`, `#/symbol/{TICKER}`,
`#/tools`, `#/tools/backtest`, `#/compare`, `#/tools/frontier`, `#/tools/metrics` (бывшая вкладка «Коэффициенты бумаги»),
`#/docs` (методика), `#/screener/stocks|funds|bonds`, `#/portfolios/lazy` (последние — заглушки «этап 3»).
Старые ссылки `?tab=backtest` и т. п. перенаправляются на новые маршруты; параметры состояния — как раньше.

## Новые функции `web/lib/metrics.js` (api) — и те же в `core/analytics/metrics.py` (snake_case)

Все — чистые функции; `s` — Series цен, `r`/`rm` — массивы доходностей, `n` — периодов в году.
```js
export function ulcerIndex(s)                       // sqrt(mean(dd_t^2)), dd_t = s_t/max_{≤t} − 1 (доли, ≤ 0)
export function martin(s, rf = 0)                   // (CAGR − rf) / ulcerIndex(s); rf — годовая
export function rSquared(r, rm)                     // correlation(r, rm)^2
export function captureRatios(r, rm)                // {up, down}: up = Σ r_t / Σ rm_t по t: rm_t > 0,
                                                    //   down — по t: rm_t < 0 (арифметический вариант; NaN, если нет периодов)
export function rollingVolatility(s, window = 21, n = 252) -> Series   // ст. откл. доходностей окна × sqrt(n)
export function parkinson(ohlc, n = 252)            // ohlc = {dates, open, high, low, close}; годовая
export function garmanKlass(ohlc, n = 252)
export function rogersSatchell(ohlc, n = 252)
export function yangZhang(ohlc, n = 252)            // k = 0.34 / (1.34 + (N+1)/(N−1))
export function periodReturns(s, asOf = последняя дата)
  -> {'1D','1W','1M','6M','YTD','1Y','3Y','5Y','10Y','ALL': {ret, cagr|null, from}}  // cagr только для > 1 года;
                                                    // точка начала — последняя дата ≤ asOf − период; нет истории -> null
export function momentum(s)
  -> {sma50, sma200, aboveSma50, aboveSma200, high52, distHigh52, mom6, mom12, score}
     // score 0–100 = среднее пяти подбаллов: цена > SMA50 (0/100), цена > SMA200 (0/100),
     // SMA50 > SMA200 (0/100), mom6 и mom12 — clamp(50 + 250·mom, 0, 100); mom6/12 — доходность 6/12 мес. без последнего месяца
export function monthlyGrid(s)
  -> {years: number[], cells: (number|null)[][] /* год × 12 */, yearTotal: (number|null)[], medianByMonth: (number|null)[]}
export function topDrawdowns(s, k = 5)
  -> [{depth, peak, trough, recovery|null, daysToTrough, daysToRecover|null}]   // по глубине, без перекрытий
export function currentDrawdown(s) -> {depth, peak, days}
export function avgDrawdown(s)                       // средняя глубина эпизодов просадки
export function totalReturnSeries(close, dividends)  // dividends: [{exDate, value}] — реинвестирование в дату отсечки;
                                                    // exDate = следующий торговый день после last_buy_date
```
`computeAll` дополнительно отдаёт `martin, ulcer_index, r_squared, up_capture, down_capture`
(без бенчмарка последние три — NaN); `LABELS_RU`/`PERCENT_FIELDS` дополнены. Формулы — в трёх местах
(инвариант 2 CLAUDE.md): методику (вкладка «Методика» в `web/`) обновляет `site`.

Уточнения реализации (api, 08.10.2026):
* Порядок ключей `MetricsReport`/`computeAll`: …, `days_to_recover`, **`martin`, `ulcer_index`**, `beta`, …,
  `correlation`, **`r_squared`, `up_capture`, `down_capture`**. В `LABELS_RU`: `ulcer_index` после `max_drawdown`,
  `martin` после `calmar`, `r_squared`/`up_capture`/`down_capture` после `correlation` (теперь 29 строк).
  В `PERCENT_FIELDS` добавлены `ulcer_index`, `up_capture`, `down_capture` (16 полей). Мартин в `computeAll` —
  `martin(p, annualRf(rf))` на ресемплированных ценах.
* Python-имена: `ulcer_index, martin, r_squared, capture_ratios, rolling_volatility, parkinson, garman_klass,
  rogers_satchell, yang_zhang, period_returns, momentum, monthly_grid, top_drawdowns, current_drawdown,
  avg_drawdown, total_return_series` (`core/analytics/metrics.py`). Ключи словарей — как в JS (camelCase:
  `daysToTrough`, `distHigh52`, `yearTotal`, …), даты — строки `YYYY-MM-DD`, «нет значения» — `None`/`null`.
  OHLC в Python — DataFrame с колонками open/high/low/close или тот же dict, что в JS.
* OHLC-оценки: строки, где хоть одна из O/H/L/C не > 0, отбрасываются. Янг–Чжан — по парам соседних строк
  (t−1, t), где обе корректны: некорректная строка исключает пары с ней, соседи не склеиваются; N — число пар (≥ 2).
* Сплиты (Python и JS, паритет): `splitFactors(dates, splits) -> number[]` / `split_factors`,
  `adjustSplits(x, splits)` / `adjust_splits(x, splits)`. splits — `[{date|tradedate, before, after}]` (сплит 1:100 —
  before=1, after=100; консолидация VTBR 5000:1 — before=5000, after=1). Цены всех дат **строго до** даты сплита
  умножаются на before/after (ряд в текущих акциях), volume делится; x — Series `{dates, values}` или OHLC
  (Python — Series/DataFrame/тот же dict). Некорректные записи (нет даты, before/after ≤ 0) пропускаются.
  Дата сплита — первый день торгов в новых акциях (tradedate ISS), поэтому «строго до». Только для рядов из
  `/history`: свечи ISS уже скорректированы (см. ниже).
* `rollingVolatility` возвращает только точки с полным окном.
* `periodReturns`: 1D/1W — календарные дни, месяцы/годы — календарные с ограничением дня концом месяца
  (как `pd.DateOffset`); значение конца — последняя точка ≤ asOf.
* `export function periodStart(dates, period, asOf = последняя дата) -> string | null` (Python —
  `period_start(dates, period, as_of=None)`): дата начальной точки периода `'1D'|'1W'|'1M'|'6M'|'YTD'|'1Y'|'3Y'|'5Y'|'10Y'|'ALL'`
  — последняя дата ≤ asOf − период (YTD — ≤ 31.12 прошлого года, ALL — первая дата), нет такой — null;
  неизвестный период — исключение. `periodReturns` выбирает начало через неё; интерфейс использует её для
  периодов графика, а не считает границы сам.
* `momentum`: high52 — максимум цен за 365 дней до последней даты; `score` — среднее **доступных** подбаллов
  (при истории < 200 точек SMA200-подбаллы не участвуют); нет ни одного — `null`.
* `monthlyGrid`: если в первом месяце ряда одна точка (месячные данные), первый месяц — только база (ячейка `null`).
* `topDrawdowns`/`avgDrawdown`: эпизод — от последней точки максимума до первого возврата к нему; текущий
  невосстановленный эпизод входит (recovery = null).
* `totalReturnSeries`: дивиденд относится на первую дату ряда ≥ exDate.

## `web/lib/symbol.js` (api) — данные страницы бумаги

```js
export const SYMBOL_CLASSES = {share:'Акция', fund:'Фонд', bond:'Облигация', index:'Индекс', metal:'Металл', currency:'Валюта'}
export async function searchSecurities(q, {fetchImpl, limit=20}={})
  -> [{secid, name, shortName, isin, cls, primaryBoard, isTraded}]           // ISS /securities.json?q=
export async function fetchSecurityInfo(secid, {fetchImpl}={})
  -> {secid, name, shortName, isin, cls, typeLabel, issuer|null, listLevel|null, currency,
      issueDate|null, firstTradeDate|null, faceValue|null, matDate|null, couponPercent|null,
      couponPeriod|null, offerDate|null, board, engine, market, benchmark}   // ISS /securities/{id}.json (description+boards)
      // benchmark по умолчанию: share/fund -> MCFTR, bond -> RGBITR (ОФЗ) / RUCBTRNS (корп.), index -> IMOEX, metal -> GOLD_CBR
export async function fetchSnapshot(secid, {fetchImpl}={})
  -> {date, last, prevClose, change, changePct, high52, low52, valueRub, marketCap|null,
      bond: {yield, duration, accruedInt, couponValue, nextCoupon}|null}   // marketdata + securities текущего режима
export async function fetchOHLC(secid, from, till, {fetchImpl}={})
  -> {dates, open, high, low, close, volume}         // дневные свечи основного режима (индексы — history: open/high/low/close)
export async function loadDividends(secid, {base, fetchImpl}={})
  -> [{recordDate, exDate, value, currency, yield|null, cancelled}]      // public/data/dividends.json (T-Invest)
export async function loadCoupons(secid, {fetchImpl}={})
  -> {coupons:[{date, value, rate}], amortizations:[{date, value}], offers:[{date, type}]}   // ISS bondization
export async function loadFundInfo(secid, {base, fetchImpl}={})
  -> {info: {issuer, commission_pct, aum_rub, asset_class, ...}|null,
      market: {min, p25, median, p75, max, n, classMedian}}     // rusetfs_funds.json; рынок — торгуемые фонды того же класса
export function dividendStats(divs, close)          // Series цен
  -> {ttmValue, ttmYield, byYear:[{year, value}], byMonth:number[12], growthStreak, payoutsPerYear}
export async function loadSymbolStats({base, fetchImpl}={}) -> {updated, items: {SECID: {...}}} | null   // public/data/symbol_stats.json
```
Все сетевые функции принимают `fetchImpl` (тесты), кэш — общий из `data.js`.

Уточнения реализации (api, 08.10.2026):
* `data.js` дополнительно экспортирует `getCached, qs, block, todayIso` (общий кэш для `symbol.js`),
  `fetchBoards(secid)` (блок boards, кэш общий с `resolveSecurity`), `fetchHistoryPages(urlFor, fetchImpl)`
  (history: первая страница, затем остальные параллельно по TOTAL/PAGESIZE), `mapLimit`, `ISS_PARALLEL = 6`.
  `fetchIssIndex` грузит страницы history параллельно (URL и результат — прежние).
* **Сплиты в ISS (проверено в браузере на живом ISS 08.10.2026):**
  - свечи (`candles`, interval 24 и 31; режимы TQBR, EQBR, TQTF) **уже скорректированы биржей задним числом**:
    GMKN 25.03.2024 close 151.38 (сплит 1:100 от 08.04.2024, реальная цена ~15 054), GMKN EQBR 2010 ≈ 51,
    VTBR 08.07.2024 = 99.65 (консолидация 5000:1 от 15.07.2024, реальная 0.01992); PLZL, TRNFP, FXRU — так же;
    месячные свечи GMKN 12.2023–06.2024 без скачка. Корректировать свечи нельзя — будет двойная корректировка;
  - **не скорректирован только `/history`** (LEGALCLOSEPRICE GMKN 03.04.2024 = 15054, VTBR 10.07.2024 = 0.01992);
  - `/iss/statistics/engines/stock/splits.json` — `{"splits":{"columns":["tradedate","secid","before","after"],"data":[…]}}`,
    57 строк, без cursor; `tradedate` — первый день торгов в новых акциях (GMKN 2024-04-08, CLOSE 152.96); есть служебные
    строки вида FIXGMKN. `/splits/{secid}.json` — тот же формат.
  - `candleborders.json` — `{"borders":{"columns":["begin","end","interval","board_group_id"],"data":[…]}}`, `begin` со
    временем (`"1997-09-22 00:00:00"`); берётся строка `interval = 24`. У IMOEX дневные свечи — с 1997-09-22.
* **Исключения (27.12.2026):** BELU (22.08.2024, 1:8) и IRAO (20.01.2015, 100:1) биржа не пересчитала и в списке сплитов не показывает.
  Они заданы в `UNADJUSTED_SPLITS` (`web/lib/data.js` ≡ `core/data/iss.py`): загрузчики свечей приводят старые цены к нынешним акциям,
  `fetchSplits` / `iss.splits` отдают эти события вместе со списком ISS. Ошибки выплат T-Invest (GEMA, BELU — на старую акцию; BSPBP — ложная
  запись) исправляет сборщик: `tinvest.fix_dividends`. Дивиденды в `dividends.json` — всегда на нынешнюю акцию, второй раз их не делить.
* `export async function fetchSplits(secid, {fetchImpl}) -> {splits: [{date, before, after}], ok}`: общий список
  `splits.json` (пагинация по `splits.cursor`, если появится, иначе по start, пока приходят новые строки), при
  недоступности — `splits/{secid}.json`; оба недоступны — `ok: false` (по одной попытке, без задержек; результат
  запоминается на сессию). `fetchSplits`/`adjustSplits`/`splitFactors` (и Python `iss.splits`, `metrics.adjust_splits`)
  — **утилиты только для рядов из `/history`**. Сейчас акции и фонды из `/history` нигде не берутся (history — только
  индексы, у которых сплитов нет, и облигации в Python-приложении), поэтому утилиты нигде не применяются.
* `fetchOHLC(secid, from, till, {fetchImpl, adjust = false})` -> `{dates, open, high, low, close, volume, splitAdjusted}`:
  - акции/фонды/облигации/металлы — свечи основного режима + прежние режимы того же рынка до `history_from`
    основного (EQBR и др. до 2013 г., **TQTF у фондов до июня 2026 г.**; LEGACY_MAIN_BOARDS или та же
    `board_group_id`), при совпадении даты — основной режим; диапазон делится на куски по 700 дней, куски грузятся
    параллельно (≤ 6), внутри куска — страницы по 500;
  - индексы — дневные свечи рынка index (`/engines/stock/markets/index/securities/{id}/candles.json?interval=24`)
    с даты начала свечей (`candleborders.json`, interval 24) и history только для периода до неё (страницы
    параллельно); `candleborders` недоступен — только history, как раньше;
  - сплиты не запрашиваются и не применяются (свечи скорректированы биржей), `splitAdjusted: true` всегда;
    `adjust: true` дополнительно применяет `fetchSplits` + `adjustSplits` — для свечей это двойная корректировка,
    опция оставлена только для отладки.
* `fetchSnapshot(secid, {fetchImpl, ohlc})`: `ohlc` — готовый результат `fetchOHLC` (high52/low52 и запасная
  цена — по нему, без отдельного запроса свечей); без `ohlc` — свечи за 380 дней, как раньше.
* `data.js` `fetchIssSecurity`/`loadAsset` используют тот же выбор текущего и прежних режимов, включая TQTF у фондов.
  Для бэктеста и других расчётов берутся цены закрытия из свечей, уже скорректированных биржей на сплиты.
* `symbol.js` экспортирует также `classify({type, group, secid, market, sectype})` и `DEFAULT_BENCHMARKS`.
* `fetchLastPrices(secids, {fetchImpl}) -> {SECID: {last, prevClose, change, changePct, board, currency}}` — последние
  цены двумя параллельными запросами ISS (`markets/shares` и `markets/index`, `securities=A,B,…`,
  `iss.only=securities,marketdata`), без свечей. last — LAST → LCURRENTPRICE → PREVPRICE (индексы — CURRENTVALUE →
  LASTVALUE); prevClose — PREVPRICE (индексы — LASTVALUE); change — доля, changePct — в %; режим — TQBR, затем TQTF,
  затем любой; currency — ISO ('SUR' → 'RUB'), у индексов null. Не найдено (облигации, металлы, сбой) — ключа нет.
  Класс: `metal` (GLDRUB_TOM и др., *metal*), `index`, `bond`, `fund` (*ppif*/*etf*, SECTYPE J/9/A/B),
  `share` (*share*/*depositary*, SECTYPE 1/2/D), `currency`; иначе `null`.
* `fetchSecurityInfo`: `couponPercent` — в % годовых (как в ISS, по имени поля), `couponPeriod` — дней
  (COUPONPERIOD или round(364 / COUPONFREQUENCY)), `firstTradeDate` — самая ранняя `history_from` режимов
  того же рынка (для SBER — EQBR), `issuer` — `emitent_title` из `/securities.json?q=` (ошибка — null).
  Для IMOEX бенчмарк — MCFTR (не сам с собой); для валют — null.
* `fetchSnapshot`: `changePct` — доля; облигации: цены — % номинала, `bond.yield` — доля, `bond.duration` — лет.
* `fetchOHLC` для индексов: `volume` — NaN; пропуски O/H/L — NaN.
* `loadDividends`: дополнительно `paymentDate, declaredDate`; `yield` — доля (`yield_value` T-Invest в %);
  `exDate` — следующий рабочий день (пн–пт, без учёта праздников) после `last_buy_date`, без неё — `recordDate`.
* `dividendStats` (без отменённых и нерублёвых, на последнюю дату `close`): `byMonth` — **число** выплат по
  месяцам exDate; `growthStreak` — число подряд идущих лет, считая назад от последнего полного года, где сумма за год больше
  суммы предыдущего года; год первой выплаты ростом не считается (год без выплат внутри истории — сумма 0,
  рост после него засчитывается);
  `payoutsPerYear` — среднее число выплат за последние 3 полных года; дополнительно `upcoming` — объявленные
  выплаты с exDate позже даты расчёта.
* `loadCoupons`: `rate` — доля годовых (`valueprc / 100`), `value` — `value_rub` или `value`, неизвестный — null.
* `loadFundInfo`: статистика комиссий — в % годовых (как `commission_pct`); торгуемые — `trade_status`
  «Торгуется» (или не указан) с комиссией > 0; `classMedian` = `median`; дополнительно `marketMedian` —
  медиана по всем торгуемым фондам. Нет файла — `{info: null, market: {… null, n: 0}}`.

## Ночной пересчёт `public/data/symbol_stats.json` (api, сборщик)

Источник `symbol_stats` в `scripts/collect_data.py` (kind `"iss"`, после RusETFs и T-Invest, бюджет 10 мин,
отдельный шаг workflow «Рейтинги» с `timeout-minutes: 15`). Бумаги: акции TQBR (SECTYPE 1/2/D) и фонды
(J/9/A/B) с историей ≥ 36 мес. Месячные цены — ISS свечи `interval=31` (один запрос на бумагу), окно — до 10 лет.
По каждой: `sharpe, sortino, omega, calmar, martin, cagr, volatility, max_drawdown, months` (rf — ключевая ставка ЦБ,
среднее за окно) и `rank: {sharpe, sortino, omega, calmar, martin}` — перцентиль 0–100 внутри класса,
`score` — среднее пяти рангов. Формат: `{"updated","source":"ISS MOEX (расчёт ИнвестАналитики)","rf","window",
"classes":{"share":{"n":…},"fund":{"n":…}},"items":{"SBER":{"class":"share", …}}}`. Санити: ≥ 100 акций.
Котировки в файл не пишутся — только рассчитанные показатели.

Уточнения реализации (api, 08.10.2026):
* Источник `default: False`: полный прогон без аргументов его не запускает (тесты `main([])` не уходят в ISS);
  запуск — `--only symbol_stats`. Новый флаг `--skip ИСТОЧНИК…` (после `--only`); шаг «Сбор» — `--skip symbol_stats`.
  Шаг «Рейтинги» — `if: success() || failure()` (выполняется и при коде 1 «Сбора»), «Сохранить изменения» — после него, `if: always()`.
* Окно — полные месяцы: `till` = конец прошлого месяца, база — цена на конец месяца за 120 мес. до `till`;
  `window = {"from", "till", "max_months": 120, "min_months": 36}`; в рейтинг — бумаги с ≥ 36 месячными доходностями.
  Акции — по **полной доходности**: `total_return_series(месячные цены, дивиденды)`, дивиденды из
  `public/data/dividends.json` (рублёвые, не отменённые; exDate — как в `loadDividends`) относятся на первую
  месячную дату ряда ≥ exDate (свечи ISS и дивиденды T-Invest — в текущих акциях, отдельной корректировки на
  сплиты нет); фонды — по ценам (дивидендов фондов в файле нет). Верхнее поле `"total_return": true`
  (false — `dividends.json` не найден, акции тоже по ценам), в каждой записи `"tr": true|false`.
  Верхнее поле `"split_adjusted": true` — по источнику (месячные свечи ISS скорректированы биржей); сплиты в прогоне
  не запрашиваются. Фонды — месячные свечи TQTF + TQBR (`iss.monthly_closes(…, legacy_boards=("TQTF",))`).
  Python: `iss.splits(secid=None)` (утилита для /history), `iss.monthly_closes(secid, start, end=None, board="TQBR",
  engine, market, legacy_boards=(), adjust_splits=False)` (s.attrs["split_adjusted"] = True), `iss.close_series(…,
  adjust_splits=False)` — поведение по умолчанию прежнее.
* `rf` — средняя по календарным дням безрисковая ставка (доля; доходность коротких ОФЗ) из
  `public/data/risk_free.json`; нет файла — сбой источника. Верхнее `rf` — за всё окно (справочно),
  `items[*].rf` — за период самой бумаги (по нему и считаются её коэффициенты).
* Ранг: `(средний ранг по возрастанию − 1) / (N − 1) × 100` внутри класса, 1 знак; одна бумага — 50; нет значения — null.
  `score` — среднее доступных рангов. Коэффициенты округлены до 6 знаков, `months` — число месячных доходностей.
* Python: `core/analytics/ranking.py` (`symbol_metrics, percentile_ranks, rank_items, mean_rate, ex_dividends`),
  `core/data/iss.monthly_closes`; загрузчик подменяется через `scripts.collect_data._symbol_stats_loader`
  (методы `securities()` -> DataFrame SECID/SECTYPE, `monthly_closes(secid, start, end)` -> Series),
  часы бюджета — `scripts.collect_data._clock`. Сбой: > 20 % бумаг, 10 сбоев подряд, бюджет или < 100 акций.

## Эталон страницы бумаги на Python: `core/analytics/symbol_page.py` (api)

Python-аналог `web/lib/symbol.js` + расчётов `web/js/page-symbol.js`; используется тестами паритета.
Результаты picklable.
```python
symbol_page.load_symbol(secid, years=None) -> {secid, info, ohlc, snapshot, dividends, coupons, fund, rating, errors}
symbol_page.load_benchmark(key, start=None) -> pd.Series      # только живые данные, сбой — исключение
symbol_page.report(data, bench, rf) -> {series, total_return, close, benchmark, periods, momentum, monthly, metrics,
    metrics_common, common_from, common_to, drawdowns, volatility, dividend_stats, errors}
public_data.symbol_stats() -> dict | None                     # public/data/symbol_stats.json целиком
```
* Ключи `info`/`snapshot`/`dividends`/`fund` — snake_case-аналоги `fetchSecurityInfo`/`fetchSnapshot`/`loadDividends`/
  `loadFundInfo` (`short_name`, `type_label`, `change_pct`, `ex_date`, `class_median`, …); `ohlc` — DataFrame
  open/high/low/close/volume (`iss.daily_ohlc` — порт `fetchOHLC`, подклейка EQBR/TQTF, у индексов candleborders + history);
  `coupons` — `iss.coupons` (только облигации); `rating` — `items[secid]` + `n_class`, `updated`, `total_return`
  (нет файла — None и текст в `errors["rating"]`, бумаги нет в рейтинге — None без ошибки).
* Ключи грузятся независимо (ошибка — None + `errors[ключ]`). Справочник ISS запрашивается один раз; его сбой —
  `info`/`ohlc`/`snapshot` = None с той же причиной, другие запросы ISS не делаются. `years` ограничивает начало
  свечей (у индексов — и history). Отказ candleborders запоминается на процесс на 10 мин (`iss.index_candle_begin`).
* `load_benchmark`: GOLD_CBR, RUONIA, CORP_CHAIN — `universe._load_live`, прочие — `iss.daily_ohlc(key)["close"]`;
  демо-подмены `universe.load_series` нет. Если бумага сама бенчмарк — интерфейс передаёт `bench=None`.
* `report`: `series` — полная доходность для акций с рублёвыми неотменёнными дивидендами (`total_return=True`), иначе
  цена; бенчмарк отклоняется (`errors["benchmark"]`, далее как без бенчмарка), если его последняя дата раньше последней
  даты бумаги > 10 календарных дней или медианный шаг дат > 5 дней. `benchmark` — бенчмарк на даты бумаги
  (последнее известное значение ≤ даты, с первой даты бенчмарка); по нему — `periods.benchmark`, `metrics`
  (`compute_all(series, benchmark, rf, 'D')` и `compute_all(benchmark, benchmark, …)`), ряды просадок и скользящей
  волатильности бенчмарка. `metrics_common` — те же отчёты только по общим датам (пересечение, без протягивания),
  `common_from`/`common_to` — его границы. `volatility` — rolling (21 день) + `close_to_close`, Паркинсон, Гарман–Класс,
  Роджерс–Сатчелл, Янг–Чжан по OHLC за `period_start('1Y')`; `dividend_stats` — порт `dividendStats` (snake_case:
  `ttm_value, ttm_yield, by_year, by_month, growth_streak, payouts_per_year, upcoming`), только акции.
* `ranking.next_weekday` — публичное имя (`_next_weekday` оставлен алиасом).

## Ассистент и выкладка в Yandex Cloud (исторически — GigaChat; теперь YandexGPT, см. ниже) (ветка `feature/yc-gigachat`)

> ⚠ Разделы про GigaChat (OAuth, сертификат Минцифры, `GIGACHAT_*`) устарели — вызов модели описан в разделе «Ассистент: YandexGPT вместо GigaChat» в конце файла.

Архитектура (вариант A): всё в Yandex Cloud, сайт закрыт логином и паролем.

```
браузер ──► API Gateway (один домен *.apigw.yandexcloud.net)
              ├─ /{path+}          → Object Storage, закрытый бакет (копия web/, public/data/, tests/fixtures/)
              ├─ /                 → редирект на /web/
              ├─ POST /api/assistant → Cloud Function `assistant` (functions/assistant/)
              └─ все маршруты защищены авторизатором: Cloud Function `auth` (functions/auth/), Basic-авторизация
```

Секреты — только в Yandex Lockbox / переменных функций и в GitHub Secrets; в репозитории и в браузере их нет.

### Cloud Function `assistant` (Python 3.12, `functions/assistant/index.py: handler(event, context)`) — зона `backend`
Запрос `POST /api/assistant`, JSON:
```json
{"question": "строка до 1000 знаков",
 "screen": {"route": "/tools/backtest", "title": "Бэктест портфелей",
            "facts": [{"id": "pf1.cagr", "label": "Лежебока плюс: в среднем в год", "value": 0.123, "unit": "pct",
                       "text": "12,3 %", "source": "расчёт ИнвестАналитики по ISS MOEX, 2011–2025"}]}}
```
Ответ 200: `{"answer": "текст", "facts_used": ["pf1.cagr"], "unverified_numbers": ["15 %"], "label": "Ответ ИИ (GigaChat). Не является индивидуальной инвестиционной рекомендацией."}`.
Ошибки: 400 (`{"error": "…"}` — пустой/длинный вопрос, > 60 фактов, неверный JSON), 429 (лимит), 502 (GigaChat недоступен) — тексты на русском.
* Числа считает только расчётное ядро: модель получает факты экрана и должна ссылаться на них. Сервис сверяет все числа
  ответа с `facts[].value`/`text` (нормализация: пробелы, запятая, %, ₽; допуск округления) — не найденные попадают
  в `unverified_numbers`, интерфейс помечает их.
* Нет индивидуальных рекомендаций (39-ФЗ, ст. 6.1): системный промпт `functions/assistant/prompts/system.md`
  (зона `ai`) + серверный фильтр вопросов «что купить/продать/куда вложить» → вежливый отказ без вызова модели.
* Персональные данные не нужны и не логируются: в журнале только маршрут, длины, коды ответа и время.
* GigaChat: OAuth `https://ngw.devices.sberbank.ru:9443/api/v2/oauth` (ключ авторизации `GIGACHAT_AUTH_KEY`,
  `GIGACHAT_SCOPE`, по умолчанию `GIGACHAT_API_PERS`), токен кэшируется до истечения; чат
  `https://gigachat.devices.sberbank.ru/api/v1/chat/completions`, модель `GIGACHAT_MODEL` (по умолчанию `GigaChat`).
  TLS — сертификат НУЦ Минцифры: путь в `GIGACHAT_CA_BUNDLE`, файл кладёт в пакет функции workflow выкладки.
* Лимиты: `RATE_LIMIT_PER_MIN` (по умолчанию 10) на IP в памяти экземпляра; `max_tokens` ответа ≤ 800.
* Зависимости — только `requests`.

### Cloud Function `auth` (`functions/auth/index.py: handler(event, context)`) — зона `backend`
Авторизатор API Gateway: проверяет заголовок `Authorization: Basic …` против `SITE_USERS`
(`логин:соль_hex:pbkdf2_sha256_hex` через запятую, 200 000 итераций, из Lockbox). Сравнение — постоянное по времени.
Окно входа: маршрут `/` без авторизатора вызывает ту же функцию — без пароля 401 + `WWW-Authenticate: Basic`,
с паролем 302 на `/web/`; браузер дальше сам шлёт Basic на все маршруты (они под авторизатором).

### `infra/` — зона `backend`
`infra/gateway.yaml` (OpenAPI-спецификация API Gateway с подстановками `${BUCKET}`, `${ASSISTANT_FUNCTION_ID}`,
`${AUTH_FUNCTION_ID}`, `${SA_ID}`), `infra/README.md` — пошаговая настройка облака для владельца (консоль или `yc`),
список секретов GitHub, бюджет-уведомление.

### Выкладка `.github/workflows/deploy-yc.yml` — зона `api`
Триггеры: push в `main`, завершение «Сбор данных», ручной запуск. Если секретов нет — job завершается успешно
с предупреждением. Шаги: синхронизация `web/`, `public/data/`, `tests/fixtures/` в бакет; новые версии функций
`assistant` (с сертификатом Минцифры) и `auth`; обновление спецификации шлюза. Два сервисных аккаунта: `ia-deploy` (ключ в `YC_SA_JSON_CREDENTIALS`, без доступа к секретам Lockbox) и
`ia-runtime` (`YC_SA_ID`: функции и шлюз). Секреты: `YC_SA_JSON_CREDENTIALS`,
`YC_CLOUD_ID`, `YC_FOLDER_ID`; переменные: `YC_BUCKET`, `YC_GATEWAY_ID`, `YC_SA_ID`, `YC_LOCKBOX_SECRET_ID`.

### Панель ассистента в `web/` — зона `site`
* `web/js/config.js`: `ASSISTANT_URL = "/api/assistant"` (тот же домен).
* `web/js/assistant.js`: кнопка «Спросить ИИ» (плавающая, видна на `/tools/*` и `/symbol/*` всегда — без фактов
  ассистент отвечает про термины) → панель (на телефоне — на весь экран) с полем вопроса, примерами вопросов и ответом.
  Ответ подписан «Ответ ИИ», числа из `unverified_numbers` подсвечены с пояснением «не найдено в расчёте».
* `value` — число или `null` (даты и периоды — только в `text`).
* Каждая страница регистрирует сборщик фактов: `registerFacts(route, () => facts[])` — берёт уже посчитанные
  интерфейсом значения (не считает заново). Если `fetch` недоступен (локально, демо) — понятное сообщение
  «Ассистент работает на опубликованном сайте».

## FinServ: редизайн, главная, логотипы компаний, скринеры, портфели (ветка `feature/finserv-redesign`)

Бренд — **FinServ** (везде вместо «ИнвестАналитика»: интерфейс, заголовки, источники «расчёт FinServ», промпт).
Режим «Просто / Подробно» убирается: одна версия, полная и понятная (подсказки «?» и «Если коротко» остаются).
Ориентир — информационная архитектура главной portfolioslab.com (набор и порядок блоков), но оформление,
тексты, графика и логотип — свои; тема **светлая**; данные — только российские.

### Дизайн-токены (`web/css/tokens.css`, подключается первым; все экраны используют только их)
```css
--font: "Montserrat", system-ui, sans-serif;   /* @font-face: web/vendor/fonts/montserrat-{cyrillic,latin}-wght-normal.woff2, 100–900 */
--bg: #F6F7F9;  --surface: #FFFFFF;  --surface-2: #F1F3F6;  --border: #E3E7ED;  --border-strong: #CBD2DC;
--text: #0E1726; --text-muted: #5B6676; --brand: #0F766E; --brand-strong: #0B5D57; --brand-soft: #E6F4F2;
--accent: #F59E0B; --pos: #15803D; --neg: #DC2626; --chart-grid: #E8ECF1;
--radius: 14px; --radius-sm: 8px; --shadow: 0 1px 2px rgb(14 23 38 / .06), 0 4px 16px rgb(14 23 38 / .06);
```
Тёмная тема не поддерживается (prefers-color-scheme игнорируем, `color-scheme: light`).

### Логотип FinServ — `web/img/finserv-logo.svg` (знак) и `web/img/finserv-wordmark.svg`
Свой: геометрический знак в скруглённом квадрате цвета `--brand`, читается и как «F», и как растущий график;
работает в 16 px (favicon) и 40 px (шапка).

### Логотипы компаний — `web/js/logo.js` (site) ← данные сборщика (api)
* api: в `public/data/tinvest_shares.json` и `tinvest_etfs.json` у каждой записи `logo` (имя файла из T-Invest
  `brand.logo_name`, например `"sber.png"`) и `logo_color` (`brand.logo_base_color`, `#RRGGBB`) — если есть.
* `logoFor(secid)` → `{url|null, color, initials}`; url = `https://invest-brands.cdn-tinkoff.ru/<имя без .png>x160.png`.
  `assetBadge(secid, size=24)` — круглый `<img>` (alt="", loading="lazy", ошибка загрузки → кружок с 1–2 буквами
  тикера на `logo_color` или нейтральном фоне). Индексы, металлы, ОФЗ — кружок с иконкой класса.
* Источник фиксируется в `docs/DATA_PERMISSIONS.md` как часть разрешения Т-Банка (T-Invest API).

### Скринеры `/screener/stocks|funds|bonds` — данные считает сборщик, браузер только фильтрует
* api, `web/lib/screener.js`:
  `loadScreener(kind, {base}) -> {updated, source, columns: [{key, label, type: "pct"|"num"|"rub"|"text"|"date", group}], rows: [{secid, name, ...}]}`
  * `stocks`: join `symbol_stats.json` (class share) + `tinvest_shares.json` (имя, сектор, лого) + `fundamentals.json`
    (P/E, P/B, EV/EBITDA, ROE, див. доходность) — колонки: тикер, название, сектор, CAGR, волатильность,
    макс. просадка, Шарп, Сортино, рейтинг (score), P/E, P/B, ROE, див. доходность.
  * `funds`: `symbol_stats` (class fund) + `rusetfs_funds.json` (УК, СЧА, комиссия, класс активов) + `tinvest_etfs.json`.
  * `bonds`: новый файл сборщика `public/data/screener_bonds.json` (ISS TQOB, TQCB; раз в сутки): secid, name,
    board, yield (доходность к погашению/оферте), duration_days, coupon_pct, coupon_freq, maturity_date, offer_date,
    listing_level, volume_rub (оборот за день), price_pct, nkd.
  * `filterRows(rows, filters)`, `sortRows(rows, key, dir)` — чистые функции (тест в tests/web).
  * **Фактические ключи колонок** (`COLUMNS[kind]` в `web/lib/screener.js`; pct — доли):
    * stocks: `secid, name, sector` (рус. подпись сектора T-Invest), `cagr, volatility, max_drawdown` (pct),
      `sharpe, sortino, score` (num), `pe, pb, ev_ebitda` (num), `roe, dividend_yield` (pct; из % T-Invest / 100).
      Строки — объединение акций symbol_stats и tinvest_shares (без 36 мес. истории — коэффициенты null).
    * funds: `secid, name, issuer, asset_class` (text), `commission` (pct; RusETFs commission_pct / 100, иначе
      T-Invest fixed_commission / 100), `aum_rub` (rub), `cagr … score` как у акций. Строки — фонды symbol_stats
      ∪ tinvest_etfs; RusETFs только обогащает (неторгуемые фонды RusETFs не попадают).
    * bonds: `secid, name, type` («ОФЗ» / «Корпоративная»), `face_currency` (text, валюта номинала), `yield, coupon_pct` (pct), `coupon_freq,
      duration_days` (num), `maturity_date, offer_date` (date), `price_pct` (num, % номинала), `nkd, volume_rub`
      (rub), `listing_level` (num).
    * `symbol_stats.json` items[secid] дополнительно: `name` (SHORTNAME ISS или null), `ret_6m` (доля; metrics.period_returns
      "6M" на конец прошлого месяца — у акций с дивидендами, у фондов по цене). Цен в файле нет (котировки
      не пишутся) — цену главная берёт из ISS в браузере. `portfolios.json` items[slug].row.`ret_6m` (доля, "6M").
      В loadScreener name из symbol_stats — запасной вариант после T-Invest/RusETFs.
    * Доп. поля строк вне columns: `logo, logo_color` (stocks/funds), `board` (bonds). Нет файла — поля null.
  * `filters`: `{q: 'текст'}` — подстрока тикера/названия; `{key: {min, max}}` — диапазон включительно (числа или
    ISO-даты, null не проходит); `{key: [..]}` — из списка; `{key: 'v'}` — точное совпадение без регистра.
    `sortRows`: dir `'asc'|'desc'` (по умолчанию desc), null всегда в конце, устойчивая, новый массив.
  * `screener_bonds.json` = `{updated, source: "ISS MOEX", boards: ["TQOB","TQCB"], data: [...]}`, сборщик
    `--only screener_bonds` (отдельный шаг workflow). Все непогашенные выпуски с ценой, без отсечки по обороту.
* site: `web/js/page-screener.js` — таблица с поиском, фильтрами по ключевым колонкам (сектор, диапазоны),
  выбором колонок, сортировкой, пагинацией (50), CSV; логотип слева от тикера; клик — страница бумаги;
  дата и источник данных над таблицей; пустые/ошибочные состояния.

### Портфели `/portfolios/lazy` и `/portfolio/{slug}` (site)
`public/data/portfolios.json` уже есть (groups, items[slug].row/…, series, series_benchmark, risk_return):
листинг с сортировкой и диаграммой «риск — доходность», страница портфеля (состав, рост 100 000 ₽ против
бенчмарка, доходность по периодам, просадки, «Как повторить» с БПИФ и комиссиями, «Открыть в бэктесте»).
Расчётов в интерфейсе нет — только данные файла (если чего-то не хватает — список для api).

### Главная `/` (site) — блоки по порядку
1. Герой: заголовок-миссия, подзаголовок, кнопка «Проверить портфель» (→ бэктест), поиск по бумагам.
2. Лента карточек готовых портфелей (из portfolios.json): название, мини-график, доходность за 6 мес.
3. «От идеи до портфеля» — 5 шагов (изучить → сравнить → выбрать → проверить на истории → подобрать доли),
   каждый ведёт в раздел.
4. Блок про диверсификацию/корреляции (пример на реальных индексах: акции, ОФЗ, золото) → граница/бэктест.
5. Сравнение двух бумаг (два поля + популярные пары SBER/GAZP, TMOS/EQMX, …) → бэктест/сравнение.
6. «Популярные бумаги» (лого, тикер, название, цена, изменение за 6 мес.) и «Лидеры рейтинга» (symbol_stats).
7. Дисклеймер. Раздел «База знаний» заменён разделом «Блог» (см. «Главная v5» и «Блог»).

## Главная v3 и палитра «серо-голубой + небесный + крем» (ветка `feature/redesign-sky`)

Заменяет «Главная v2» и тиффани-палитру. Макет — `design-variants/final.html`. Тексты — сухие и предметные.
Расчётов в интерфейсе нет: только данные файлов сборщика и функции `web/lib/`.

### Палитра (`web/css/tokens.css`; имена переменных сохранены, значения новые)
`--deep #3F4F5A` (заголовки, тёмные блоки, подвал) · `--ribbon #262F36` (лента котировок) · `--brand #95B7D0` (линии, рамки, заливки) ·
`--brand-strong #427194` (акцент для текста и цифр) · `--brand-fill #CFDFEA` (заливка кнопок) · `--on-brand #29333A` (текст на акценте) ·
`--rose #E39A92` (отрицательное, коралловый) · `--sand #EBD3A0` (тёплый акцент: линии, бейджи «Скоро») · `--bg #F4F6F8` · `--gray-2 #E9ECEF` ·
`--input-border #7A8791` (контур полей ввода, контраст ≥ 3:1). Цвет графиков и шкала корреляций — тёмный конец `#29465E` (последний цвет `SEQ` в `charts.js`).
Шрифт — Montserrat. Главная использует токены через локальные псевдонимы `--hx-*` в начале `web/css/home.css`.

### Главная — блоки по порядку (`web/js/page-home.js`, `home-screens.js`, `cycle.js`, `web/css/home.css`)
1. **Герой** (`#home-hero`, на всю ширину окна): фото `img/photos/hero.jpg` (srcset 800/1400/2000 w; `src` подставляется при первом показе главной, на других
   маршрутах не качается; нет файла — градиент `--deep`), затемнение слева, золотая линия и полоска, заголовок капсом, две кнопки, поиск `#home-search`,
   три пункта. Справа окно продукта (Бэктест, Скринеры, Мой портфель, НПФ) с плавающими чипами и телефоном (≥1100 px). Числа «Бэктеста» — из
   portfolios.json (портфель 60/40), «Скринеров» — из symbol_stats.json; остальное — пример, подпись под окном это говорит.
2. **Лента котировок** (`#home-tape`, `aria-hidden`, ссылки `tabindex=-1`): доходность индексов за год из indices.json; пауза по hover/focus; при
   reduced-motion стоит; нет данных — скрыта.
3. **Факты:** 4 плашки одной высоты (20+ лет; число бумаг из symbol_stats; 33 НПФ — константа; число индексов).
4. **«От идеи до портфеля»:** 6 шагов («Светлое меню») + тёмная карточка с окном шага. Шаги «База знаний», «Симулятор инвестиций», «Учёт расходов» —
   (v5: шаг 01 — «Блог», без «Скоро», `#/learn` → `#/blog`); «Симулятор» и «Расходы» — готовые разделы `#/simulator`, `#/budget`.
5. **«Готовые стратегии»:** горизонтальная лента со scroll-snap, все стратегии portfolios.json, карточка 264 px.
6. **«Корреляции»:** тепловая карта; фон от нейтрального к `#29465E`, белый текст от 0,68 (контраст ≥ 4,4 у любого текста); «Что видно», «Что это значит».
7. **«Сравнить две бумаги»** (логика прежняя, `#home-compare`). 8. **«Популярные бумаги»:** 12 плашек (6/4/2 колонки). 9. **«Индексы рынка»:** лента, все индексы
   (карточка 232 px). 10. **«Куда дальше» (удалён в v6, картинки переехали в плитки «От идеи до портфеля»):** 6 карточек одного размера (3×2 от 1100 px, 2×3 на планшете, 1 колонка на телефоне): Готовые портфели, Скринеры, Мой портфель,
   Блог (v5), Симулятор инвестиций, Учёт расходов. Обложка — `web/img/promo/nx-{portfolios,screeners,my,learn,simulator,budget}.jpg`
   (1400×875, 16:10, `loading="lazy"`); нет файла — `<img data-optional>` убирается, остаётся градиент палитры (ошибку обрабатывает page-home.js). Описание — line-clamp 2.
   Экраны окон (`home-screens.js`): линии бэктеста и просадки рисуются по рядам portfolios.json (ряд просадок — `metrics.drawdownSeries`), логотипы — `[data-logo]`
   → `assetBadge` (logo.js), спарклайны скринера — детерминированная форма (в symbol_stats рядов нет), счётчик стоимости — `data-count`. 
11. Подвал (тёмный, `style.css`).

### Автосмена и ленты
`cycle.js` — общая автосмена (5 с, `root.dataset.interval`): кнопки с `aria-current`, пауза при наведении, клавиатурном фокусе и скрытой вкладке, выключена при
prefers-reduced-motion. Первый ручной выбор (клик/тап/Enter) останавливает её (`data-cycle="stopped"`); кнопка «Пауза/Продолжить» (`aria-pressed`) в героя и в блоке шагов.
Ленты: обёртка `role=region` с `aria-label`, прокрутка стрелками (`aria-disabled`, не `disabled`) и с клавиатуры. Окна экранов — панели в одной ячейке grid (высота
по самой высокой, без обрезки). Все плашки в рядах — grid с одинаковыми размерами, текст не вылезает (`overflow-wrap`, clamp 2 строки + `title`).

### Навигация
Шапка: логотип, меню «Инструменты ▾ (Бэктест, Сравнение бумаг, Граница Марковица, Коэффициенты бумаги) · Портфели · Скринеры ▾ (Акции,
Фонды, Облигации) · Методика», поиск; активный раздел подсвечен; хлебные крошки на внутренних страницах.

### Сравнение бумаг

`#/compare?s=<тикеры через запятую>&from=YYYY-MM-DD&till=YYYY-MM-DD` хранит 2–10 бумаг и период. Ссылки с `a` и `b` поддерживаются. При выборе пары на главной расчёт начинается автоматически. Ссылка без тикеров открывает форму инструмента. Параметры портфельного бэктеста хранятся отдельно.

Цены загружает `getMany`. `web/lib/compare.js` использует дивиденды T-Invest с резервным источником ISS, купоны и амортизации ISS. Отменённые дивиденды пропускаются. Дивиденды по дате отсечки, купоны и амортизации по датам выплат реинвестируются в ряд полной доходности перед его выравниванием на общие даты и приведением к 100. Для рублёвых облигаций цена берётся из истории ISS с историческим номиналом и НКД. Для индексов и демо-данных используется готовый ряд.

В таблице показаны дивидендная доходность, купоны и амортизация на бумагу и доходность YTD на последнюю общую дату от последнего закрытия в декабре предыдущего года. YTM для рублёвых облигаций — XIRR грязной цены на конечную дату, известных будущих купонов, амортизаций и остатка номинала при погашении. YTM отсутствует при неполном графике будущих выплат. При недоступных исторических выплатах, валютном несоответствии или отсутствии НКД показывается ценовая динамика с пометкой. Частота метрик дневная, для месячных демо-рядов — месячная.

Общая таблица показывает доходность и риск всех выбранных бумаг за общий период. Разделы «Акции», «Облигации» и «Фонды» показывают доступные поля `COLUMNS` соответствующих скринеров с датой их среза. В каждой строке зелёным и красным выделяются лучшие и худшие сопоставимые значения. Для риска и комиссий предпочтительны меньшие значения, для отрицательной просадки — значение ближе к нулю. Мультипликаторы сравниваются среди положительных значений, ставки облигаций — при совпадении валюты номинала.

Дивидендная доходность за период и график дивидендов показаны в процентах от цены каждой бумаги на первую общую дату. Дивиденд отмечается датой выплаты, если она известна, иначе датой отсечки. График купонов показывает рубли на бумагу по датам выплат. Однодневные выплаты одной бумаги суммируются.

### Ассистент — на всех страницах
Плавающая кнопка «Спросить ИИ» внизу справа видна на всех маршрутах (на страницах без фактов ассистент отвечает
про термины и устройство платформы).

### Шрифт чисел и тикеров
Моноширинный шрифт не используется: `.mono`, `code` (кроме формул в методике) — Montserrat с
`font-variant-numeric: tabular-nums`. Таблицы — tabular-nums.

### Страница портфеля — правки
* Коэффициенты эффективности не отображаются — исправить (данные `report.metrics` / `benchmark_metrics`).
* Блок «Просадки»: аккуратные KPI-плашки в одну сетку (глубина, дата, длительность, восстановление), без наездов.
* Графики роста и просадок — линия без заливки.

## Ассистент: провайдеры модели (YandexGPT, Gemini); ранее вместо GigaChat (ветка `feature/yandexgpt`)

Причина: из Yandex Cloud сервер чата GigaChat не отвечает ни на какие запросы (проверено `X-Diag`: OAuth работает, models/chat/chat_stream — ReadTimeout), с компьютера владельца — отвечает за ~1 с. YandexGPT живёт внутри того же облака.

Контракт `POST /api/assistant` (запрос/ответ, фильтр рекомендаций, сверка чисел, лимиты, журнал без персональных данных) **не меняется** — меняется только вызов модели в `functions/assistant/`.

### Вызов модели (зона `backend`)
* `POST https://llm.api.cloud.yandex.net/foundationModels/v1/completion`, заголовки: `Authorization: Bearer <IAM-токен>`, `x-folder-id: <folder_id>`, `Content-Type: application/json`.
* Тело: `{"modelUri": "gpt://<folder_id>/<модель>/latest", "completionOptions": {"stream": false, "temperature": 0.2, "maxTokens": "500"}, "messages": [{"role": "system", "text": …}, {"role": "user", "text": …}]}`.
  Модель — env `YANDEX_MODEL` (по умолчанию `yandexgpt`; `yandexgpt-lite` — дешевле и быстрее).
* Ответ: `result.alternatives[0].message.text`; статус альтернативы `ALTERNATIVE_STATUS_FINAL` (при `CONTENT_FILTER` — вежливое сообщение, 502 не нужен: ответ 200 с отказом `REFUSAL`).
* IAM-токен — из `context.token["access_token"]` (у функции есть сервисный аккаунт `ia-runtime`; `handler(event, context)` уже получает context). Ни ключа модели, ни OAuth, ни сертификата Минцифры больше нет.
* `folder_id` — env `YC_FOLDER_ID` (идентификатор, не секрет), задаётся при выкладке.
* Роль `ai.languageModels.user` у `ia-runtime` на каталог.
* Ошибки: 401/403 от API → 502 «Нет доступа к ассистенту (настройка доступа).»; 429 → 502 «Лимит запросов ассистента, попробуйте позже.»; прочее → 502 «Ассистент временно недоступен. Попробуйте позже.». `detail` в ответе 502 — шаг, провайдер и код: `chat[yandex]: 429`, при откате с Gemini — `chat[yandex]: … (после chat[gemini]: 503)`.
* Формат сообщений: `build_messages` отдаёт `[{"role","text"}]` (system + один user: факты экрана и вопрос — как сейчас).
* Метка: `label(provider)` = «Ответ ИИ (YandexGPT|Gemini). Не является индивидуальной инвестиционной рекомендацией.»; при отказе по фильтру вопроса (модель не вызывалась) — «Ответ ИИ. Не является …».
* Ответ 200 содержит `provider`: `"yandex"` | `"gemini"` | `"none"` (отказ без вызова модели); `label` соответствует фактически ответившему провайдеру.

### Провайдеры: Gemini с откатом на YandexGPT
* `ASSISTANT_PROVIDER` = `yandex` (по умолчанию) | `gemini`. Gemini: `POST https://generativelanguage.googleapis.com/v1beta/models/{модель}:generateContent`, ключ `GEMINI_API_KEY` в заголовке `x-goog-api-key`; модель — `GEMINI_MODEL` (по умолчанию `gemini-3.8-flash`, запасные при 503/429/404). Нет ключа — сразу YandexGPT.
* Откат на YandexGPT при ошибке Gemini, пустом или обрезанном (`MAX_TOKENS`) ответе и при блокировке по безопасности; отказ `REFUSAL` — только если YandexGPT тоже вернул `CONTENT_FILTER`.
* Предохранитель экземпляра: после 403, 400 с текстом про location/region/not supported, сбоя соединения Gemini не вызывается 10 минут (ReadTimeout — 90 с), затем одна пробная попытка; в журнале `gemini_skipped=true`. Прочие 400 — откат без паузы.
* Заголовок `X-Assistant-Provider: gemini|yandex` учитывается только при `ALLOW_PROVIDER_OVERRIDE=1` (на время сравнения моделей).
* Бюджет времени: Gemini ≤ 12 с, YandexGPT ≤ 14 с, общий дедлайн 27 с от старта.
* Неизвестное значение `ASSISTANT_PROVIDER` — запись `provider_invalid` в журнал и YandexGPT.

### Провайдеры: GigaChat с откатом на YandexGPT (ветка `feature/daniil-gigachat`)
* `ASSISTANT_PROVIDER=gigachat`, ключ `GIGACHAT_AUTH_KEY` (Lockbox); нет ключа — сразу YandexGPT. OAuth: `https://ngw.devices.sberbank.ru:9443/api/v2/oauth`,
  чат: `https://api.giga.chat/v1/chat/completions` (прежний адрес отключён 25.12.2026). TLS — `russian_trusted_ca.pem` (УЦ Минцифры), проверка не отключается.
* Инструменты те же (`tools.py`), передаются полем `functions`; результат — сообщение с ролью `function` и JSON-строкой.
* 402/404 — следующая модель из `GIGA_MODELS`; остальные ошибки, пустой или обрезанный ответ и тематический фильтр — YandexGPT.
* `provider: "gigachat"`, метка «Ответ ИИ (GigaChat). …». Бюджет — 15 с от старта, общий дедлайн прежний.

### Таблицы помощника = скринеры сайта
* `scripts/assistant_rows.mjs` отдаёт строки `loadScreener` (stocks, funds, bonds) и `loadIssuersScreener`; `scripts/build_assistant_kb.py` раскладывает их
  в `kb/db.json`. Расчётов в Python нет: меняется скринер — меняется и помощник. При выкладке нужен Node.
* `issuers` — все годовые и LTM периоды `loadIssuersScreener`; `npf_holdings` — `fundView` (`web/lib/npf.js`) на последнюю дату раскрытия; `docs` — тексты страницы
  «Методика» из `web/index.html` (без формул) и `web/js/glossary.js`. Ещё: `key_rate`, `indices`, `index_years`, `fund_structure`, `fund_news`.
* `funds` включает все ПИФ витрины ЦБ (отдельной таблицы `pif` больше нет); `history_years` — срок, за который посчитаны CAGR, волатильность, просадка и Шарп.

### Выкладка (зона `api`) и `infra/` (зона `backend`)
* Из `deploy-yc.yml` убрать шаг сертификата Минцифры и `--environment GIGACHAT_CA_BUNDLE`, `--secret GIGACHAT_AUTH_KEY`; добавить `--environment YC_FOLDER_ID=$YC_FOLDER_ID,YANDEX_MODEL=yandexgpt` для `assistant`. Таймаут функции остаётся 30 с.
* `setup.sh`/`README`: больше не спрашивать ключ GigaChat; роль `ai.languageModels.user` для `ia-runtime` на каталог; секрет Lockbox содержит только `SITE_USERS` (ключ `GIGACHAT_AUTH_KEY` в существующем секрете остаётся неиспользованным — его можно удалить в консоли).

## Индексы, логотипы по правилу, ровная вёрстка, сбор данных через сертификат Минцифры (ветка `feature/indices-logos-layout`)

### Сбор данных: ISS и сертификат Минцифры (зона `api`) — блокер остальных пунктов
С ~21.11.2026 `iss.moex.com` отдаёт сертификат УЦ Минцифры (цепочка Russian Trusted Sub CA → Russian Trusted Root CA), которого нет в certifi и в системных хранилищах, поэтому ежедневный сбор падает («ISS недоступен» — по сути ошибка проверки TLS) и `risk_free`, `symbol_stats`, `portfolios`, `screener_bonds` не обновляются. Проверено: с пакетом root+sub запрос к ISS проходит (HTTP 200).
* `core/data/iss.py` (и общий HTTP-код ISS, если он есть отдельно) использует пакет сертификатов из env `ISS_CA_BUNDLE`; если не задан — переменная `TINVEST_CA_BUNDLE` (тот же пакет «certifi + Минцифры», который уже собирает `collect-data.yml`); если не задан и она — поведение как раньше (certifi). Так же для ЦБ, если `cbr.ru` отдаёт тот же УЦ (проверь по коду/логам; в последнем прогоне «Сбор» (ЦБ, T-Invest, RusETFs) прошёл успешно — трогать не надо без причины).
* `collect-data.yml`: во всех шагах, ходящих в ISS (Сбор, Рейтинги, Портфели, облигации, индексы), выставить `ISS_CA_BUNDLE` на тот же файл, что и `TINVEST_CA_BUNDLE`; шаг «Сертификаты Минцифры» уже есть — сделай так, чтобы он выполнялся до всех этих шагов и пакет жил в `$RUNNER_TEMP`.
* Тесты — через monkeypatch `requests` (сеть недоступна); проверить, что `verify=` берётся из env.

### Логотипы по правилу (зоны `api` + `site` B)
* **Акция, облигация → логотип эмитента; фонд → логотип управляющей компании; индекс → без логотипа** (индексы — корзины, у них свой значок класса и цвет, см. ниже).
* api: акции и фонды — как уже сделано (`logo`, `logo_color` из T-Invest `brand` в `tinvest_shares.json`, `tinvest_etfs.json`; бренд ETF в T-Invest — управляющая компания, добавить `brand` (имя бренда/УК) рядом с `logo`). Облигации — новый шаг сборщика `tinvest_bonds` (T-Invest `Bonds`, только чтение): `public/data/tinvest_bonds.json` `{updated, source, data: [{ticker, isin, name, logo, logo_color, brand}]}` — только записи, где есть `logo`; `ticker` = SECID ISS. Токен — `TINVEST_TOKEN` (как у остальных шагов T-Invest); при ошибке шага остальные не падают.
  **Фактически:** шаг `--only tinvest_bonds` (`default=False`, порог ≥ 100 записей), файл `{updated, source: "T-Invest API", data: [{ticker, isin, name, logo, logo_color, brand}]}` — без записей без `logo`, один на тикер, `logo_color`/`brand`/`isin` могут отсутствовать. В `tinvest_shares.json` и `tinvest_etfs.json` у записей добавлено `brand` (имя бренда; у фонда — УК), если T-Invest его отдаёт.
* site B (`web/js/logo.js`): `logoFor(secid, kind)`: `kind` = share | bond | fund | index (если не передан — определять по наличию в файлах: tinvest_shares → share, tinvest_etfs → fund, tinvest_bonds → bond). `assetBadge(secid, size, {kind})`; у значка `title`/`alt=""` + имя эмитента/УК в `title`. В скринере фондов — колонка «УК» с логотипом УК и названием (RusETFs `issuer` — название, лого — из бренда ETF). У индексов в поиске/таблицах — значок-«корзина» цвета класса.

### Индексы — отдельный раздел `/indices` (api + site B)
* **api, фактически (ключи сверху — как в файле):** корень `{updated, source, as_of, items}`; `as_of` — максимальная последняя дата рядов; `items[]` — ровно ключи контракта (`key, name, short, class, kind, description, since, series, ret_ytd, ret_1y, cagr_5y, cagr_10y, max_drawdown, volatility_1y, etf`). Доли — в долях (0.1193 = 11,93 %); `ret_*`, `cagr_*`, `volatility_1y` могут быть `null` (короткая история); `series` — до 121 месячной точки (последний наблюдаемый день месяца), база 100 на первой дате окна; `max_drawdown` — за окно series (≤ 0); `volatility_1y` — по 12 последним месячным доходностям × √12; `etf_note` (необязательно, строка) — оговорка, если фонд лишь приближённо повторяет индекс (SUGB, SBLB, AMGB, LQDT, SBBC, DIVD); `ret_*`/`cagr_*` считаются по исходному (дневному) ряду, `updated` начального файла = `as_of`T00:00:00+00:00; при сборе пропущенные ключи — в status.json `skipped_keys`. `etf` — `[{secid, name}]`, только биржевые тикеры (ОПИФ и пустое поле каталога дают `[]`), имя из rusetfs_funds/tinvest_etfs (нет — тикер). `kind`: price — IMOEX, MOEXEU, GOLD_CBR, GLDRUB_TOM; остальные total_return. Состав — 14 ключей `core/analytics/indices.py: INDEX_INFO` (без RUCBITR/RUCBTRNS); индекс без данных пропускается, шаг падает при < 8 индексов. Код — `core/analytics/indices.py`, шаг `--only indices` (`default=False`). Начальный файл (демо) не содержит IMOEX и GLDRUB_TOM — их нет в фикстурах.
* **api (требование):** шаг сборщика `indices` → `public/data/indices.json`:
  `{updated, source, as_of, items: [{key, name, short, class, kind, description, since, series: [[YYYY-MM-DD, значение]], ret_ytd, ret_1y, cagr_5y, cagr_10y, max_drawdown, volatility_1y, etf: [{secid, name}]}]}`.
  * Состав — каталог `core/data/universe.py: CATALOG` (индексы и ряды: MCFTR, IMOEX, MEBCTR, IRDIVTR, MOEXEU/MEEUTR, RGBITR, RUGBITR1Y/5+/10Y, RUCBITR, RUCBTRNS, CORP_CHAIN, GOLD_CBR, GLDRUB_TOM, RUONIA и т. д. — что там реально есть); дубли склейки (RUCBITR/RUCBTRNS/CORP_CHAIN) не показывать: оставить CORP_CHAIN как «Корпоративные облигации».
  * `class`: «Акции» | «Облигации гос.» | «Облигации корп.» | «Золото» | «Денежный рынок» (как `assetClass` в каталоге); `kind`: «price» | «total_return» (ценовой / полной доходности); `description` — одно предложение простыми словами, что за корзина; `etf` — БПИФ-аналоги из поля каталога `etf`.
  * `series` — месячные значения, нормированные к 100 на первой дате окна, окно — до 10 лет (для коротких — всё); метрики — через существующие функции `core/analytics/metrics.py` (CAGR, просадка, волатильность), не новые формулы.
  * Метка «as_of» — последняя дата ряда. Если ISS недоступен, шаг не падает остальным (как другие), прежний файл не трогается.
  * **Начальный файл:** сразу сгенерировать `public/data/indices.json` из эталонных месячных рядов `tests/fixtures/` (тех же, что использует демо) с `source: "эталонные месячные ряды"` — чтобы раздел не был пустым до первого успешного ночного сбора; ночной сбор перезапишет его свежими данными.
* **site** — `web/js/page-indices.js` (+ `web/css/indices.css`), роут `#/screener/indices?k=index|indicator&g=<группа>`, контейнер `#indices-root`:
  * Вид «Индексы / Индикаторы» → группы (подборки Мосбиржи, `web/lib/indices-catalog.js: GROUPS`) → строки одного вида: два крупнейших участника (у индикаторов — Au/Ag/Pt/Pd или %), название, мини-график (`web/js/minichart.js`: серый, период изменения — цветом), изменение за день и значение. Ставки RUSFAR — в п. п. Остановленный расчёт (отстал от табло больше 7 дней) — без изменения за день.
  * Раскрытие строки: динамика (за день, с начала года, за год), структура с весами, похожие фонды.
  * Данные — ISS из браузера: табло рынка index, свечи, `statistics/.../analytics`, `securitygroups/.../securities` (прокси должен пропускать), валютный рынок (металлы); RUONIA и золото ЦБ — файлы сборщика. В демо ISS не запрашивается.
  * На главной — блок «Индексы и индикаторы рынка»: две колонки теми же строками.
  * В поиске подсказки индексов помечены бейджем «Индекс».

### Ровная вёрстка и единый фон (зона `site` A)
* **Бэктест, блок «Параметры»:** все поля в одной сетке с одинаковой шириной колонок (`repeat(auto-fit, minmax(220px, 1fr))`), одинаковой высотой (44 px), подписи над полями в одном стиле и на одной линии, одинаковые отступы; чекбоксы/переключатели — отдельным рядом; на 375 px — одна колонка.
* **Фон:** сейчас видна граница фона героя и фона ниже (два отдельных фона). Сделать единый фон страницы: общий градиент/свечения на уровне `body` (или фиксированный слой под всей страницей), геометрия героя растянута на всю ширину вьюпорта и плавно гаснет к фону страницы (mask/градиент), у `.hero` нет собственного цвета фона и нет жёсткого нижнего края.
* **Выравнивание заголовков:** все заголовки секций и подзаголовки — только по левому краю одной колонки (`text-align: left`, без центрирования в `.block-head`, `.cta`, `.panel-head` и т. п.); проверить главную, скринеры, портфели, инструменты, методику.

## Мой портфель, ребалансировки, прокси биржи, логотипы УК (ветка `feature/my-portfolio-proxy-uklogos`)

### A. Прокси биржи и ЦБ через облачную функцию (зона `backend`) — чтобы живые данные работали в браузерах
`iss.moex.com` отдаёт сертификат УЦ Минцифры (браузеры без корневого сертификата не доверяют → цены на главной, страница бумаги, котировки «Моего портфеля» не загружаются). Запросы идут через ту же публичную точку входа (шлюз), функция делает их сама.
* Функция `iss-proxy` (`functions/iss-proxy/index.py`, Python 3.12, зависимости — только `requests`, сервисный аккаунт `ia-runtime`, без секретов): `GET /iss/{path+}` → `https://iss.moex.com/iss/{path}`; `GET /cbr/{path+}` → `https://www.cbr.ru/{path}` (нужны курсы валют: `scripts/XML_daily.asp?date_req=DD/MM/YYYY`, `scripts/XML_dynamic.asp`). Пакет сертификатов для ISS — **в репозитории**: `functions/iss-proxy/russian_trusted_ca.pem` (корневой + подчинённый УЦ Минцифры, это публичные сертификаты; отпечатки SHA-256 закреплены: root `D26D2D0231B7C39F92CC738512BA54103519E4405D68B5BD703E9788CA8ECF31`, sub `BBBDE2103E790B999EC62BD03CF625A5A2E7C316E10AFE6A490EEDEAD8B3FD9B`; склейка — через перевод строки между сертификатами, файл в LF; тест на отпечатки). ЦБ — системные сертификаты (certifi).
* Безопасность: только GET; путь из белого списка (ISS: `engines/`, `history/engines/`, `securities`, `securities/`, `statistics/engines/`, `index.json`, `markets/`, `securitygroups/`; ЦБ: `scripts/XML_daily.asp`, `scripts/XML_dynamic.asp`), без `..`, без схемы/хоста/`@` в пути, длина пути ≤ 300, query ≤ 1500 знаков, значения query — без управляющих символов; хост и схема зашиты в коде (SSRF невозможен); таймаут 20 с; ответ ≤ 2,5 МБ (`MAX_BYTES = 2_500_000`, иначе 502 JSON; base64 + лимит шлюза), значение одного параметра query ≤ 1500; кэш функции — ≤ 200 записей и ≤ 40 МБ суммарно, тела > 500 КБ не кэшируются; проксируются только статус 200/404/… ISS как есть, тип `application/json`/`text/xml`; в ответ — `Cache-Control: private, max-age=60`; 4xx/5xx ISS отдавать как 502 с коротким JSON (`{"error":"ISS недоступен"}`); журнал: только путь и код, без query.
* Шлюз (`infra/gateway.yaml`): маршруты `/iss/{path+}` и `/cbr/{path+}` (GET, `siteAuth`, интеграция с функцией, `${ISS_PROXY_FUNCTION_ID}` — новая подстановка; `envsubst` в `deploy-yc.yml` — расширить список переменных). Выкладка `deploy-yc.yml`: создание/версия функции `iss-proxy` (256m, 30s, без секретов), `ISS_PROXY_FUNCTION_ID` в GITHUB_ENV; `infra/README.md` — коротко.
* Браузер: `web/lib/data.js`: `export const ISS_BASE = globalThis.FINSERV_ISS_BASE ?? (location в браузере на *.apigw.yandexcloud.net ? "/iss" : "https://iss.moex.com/iss")` и `export const CBR_BASE` аналогично (`"/cbr"` / `"https://www.cbr.ru"`); `web/js/config.js` — то же (если константа используется). Сегодняшнее поведение вне шлюза (локально, тесты, node) не меняется. Эту единственную правку в `web/lib/data.js` делает `backend`.

### B. «Мой портфель» и «Ребалансировки»
Маршруты `#/my` («Мой портфель», `page-myportfolio.js`, `#my-root`) и `#/my/rebalance` («Ребалансировки», `page-rebalance.js`, `#rebalance-root`) уже подключены (пункт меню «Мой портфель»). **Данные пользователя хранятся только в его браузере** (localStorage, ключ `finserv.portfolio.v1`, всё в try/catch; без него — в памяти вкладки) + экспорт/импорт JSON и CSV; на странице — заметка об этом.
* **Хранилище** (`web/js/portfolio-store.js`, зона `site`): `{version: 1, nextId, portfolios: [{id, name, created, benchmark, target: {SECID: доля}, rebalance, band, last_rebalance}], transactions: [{id, portfolio_id, date, type, secid, qty, price, amount, fee, note}]}`; методы как у Python `Ledger`: `portfolios()`, `createPortfolio(name, {benchmark})`, `updatePortfolio(id, fields)`, `deletePortfolio(id)`, `transactions(pid)`, `addTx(pid, tx)`, `deleteTx(id)`, `importCsv(pid, text) -> n`, `exportJson()`, `importJson(text)`, `subscribe(fn)`. Название портфеля уникально.
* **Расчёты (чистые функции, зона `api`)** — портируют `core/portfolio/ledger.py`, `core/portfolio/rebalance.py` и `core/data/quotes.py` **точно** (те же формулы, тот же порядок операций; Python остаётся эталоном для паритетных тестов):
  * `web/lib/ledger.js`: `TX_TYPES` (BUY/SELL/DIVIDEND/COUPON/DEPOSIT/WITHDRAW/FEE/TAX → русские подписи), `cashFlow(tx) -> number[]` (по каждой операции), `externalFlows(tx) -> [{date, amount}]` (по датам, отсортировано), `positions(tx) -> {positions: [{secid, qty, avgCost, invested, realized, income}], cash}`, `valuation(tx, quotes) -> {rows, cash}` (строки как столбцы Python-таблицы: `{secid, name, qty, avgCost, price, value, invested, unrealized, realized, income, share, ret}`; `value`/`price` = null, если нет цены), `valueHistory(tx, prices) -> {dates, value, twr, missingPrices}` (`prices` — Frame из `web/lib/data.js`: `{dates, cols}`), `parseCsv(text) -> tx[]` (столбцы `date,type,secid,qty,price,amount,fee,note`; валидация, понятные ошибки с номером строки), `toCsv(tx) -> string` (строковые поля, начинающиеся с `= + - @ \t \r`, получают префикс `'`; числа не трогаются), `portfolioSummary(valuationRows, cash, flows, today?) -> {total, netIn, gain, gainPct, xirrFlows, alloc}` (`gainPct` = null при netIn = 0; `xirrFlows` = отрицательные внешние потоки + `{date: today, amount: total}` — прямо в `backtest.xirr`; `alloc` = `[{label, value, share}]` по возрастанию стоимости, бумаги и «Деньги»), `twrPercent(twr) -> number[]` (× 100), `validateTx(tx) -> string[]`.
  * `web/lib/ledger.js`: `applySplits(tx, splits = {}) -> tx[]` (`apply_splits` в Python; `splits` — `{SECID: [{date, before, after}]}` из `symbol.fetchSplits`): у операций раньше даты дробления `qty × after/before`, `price × before/after`, суммы не меняются; исходный массив не меняется. Вызывается перед `valuation`/`valueHistory` (цены ISS скорректированы на дробления задним числом).
  * `web/lib/rebalance.js`: `schedule(rule, startIso, n = 8) -> ISO[]` (правила — те же ключи, что `REBAL_LABELS` в `web/lib/backtest.js`), `driftReport(current, target, band) -> rows`, `rebalanceOrders(values, target, prices, lots, cash, commission) -> rows`, `toIcs(dates, portfolio, description) -> string` (экранирование RFC 5545: `\ , ;` и переводы строк → `\n`, CR убирается, имя портфеля без CR/LF; Python `to_ics` так же), `normalizeTarget(map) -> {SECID: доля}` (сумма 1; отрицательные/нечисловые → 0; сумма ≤ 0 → `{}`), `equalTarget(secids) -> {SECID: 1/n}`, `factShares(rows [{secid, value}], cash = 0) -> {SECID: доля}` (знаменатель Σ value + cash), `ordersTotals(orders) -> {buy, sell, fees}`.
  * `web/lib/quotes.js`: `getQuotes(secids, {fetchImpl}) -> {SECID: {price, name, lot, board, market, currency}}` (цена в рублях за 1 бумагу; облигации — с НКД; валютные — по курсу ЦБ из `CBR_BASE`, при недоступности курса `price = null`), `priceHistoryRub(secids, startIso, endIso, {fetchImpl}) -> Frame`. ISS — через `ISS_BASE` и `getCached`.
* **Страницы (зона `site`)**:
  * «Мой портфель»: выбор/создание/удаление портфеля, форма добавления операции (дата, тип, тикер, количество, цена, сумма, комиссия; пояснение «для покупок/продаж сумму можно оставить пустой — будет количество × цена»), импорт CSV (+ образец), экспорт CSV/JSON, импорт JSON; карточки итогов (стоимость, внесено нетто, результат ₽ и %, XIRR годовая, свободные деньги — через `engine.backtest.xirr` по `externalFlows` + текущая стоимость; без XIRR, если у части бумаг нет цены — с предупреждением); вкладки «Позиции» (таблица с логотипами + столбчатая диаграмма долей), «Динамика и метрики» (график стоимости, TWR против бенчмарка, таблица показателей — `buildMetricsTable`/`computeAll`, предупреждения о днях без цены), «Сравнение со стратегиями» (TWR против `STRATEGIES` через `runBacktest`), «Операции» (таблица, удаление). Тексты — простым языком; дисклеймер.
  * «Ребалансировки»: выбор портфеля (из того же хранилища), редактор целевых долей (тикер, % — сумма нормируется), периодичность (`REBAL_LABELS`) и коридор, «Сохранить правило»; «Ближайшие даты» с кнопкой «Добавить в календарь (.ics)»; отклонение от целей (графики Chart.js: цель/факт, предупреждение о выходе из коридора, таблица); «Заявки для ребалансировки» (переключатель «Распределить свободные деньги», комиссия брокера %, таблица, итоги покупок/продаж/комиссий, округление до лотов); «Отметить ребалансировку выполненной». Бумаги без цены исключаются из расчёта с предупреждением (как в Python).
  * Цены — только через `web/lib/quotes.js`; интерфейс ничего не считает сам (инвариант 3).

### C. Логотипы управляющих компаний (зоны `api` + `site`)
Факт: у T-Invest `brand` фонда — не логотип УК, а иконка продукта (у «Т-Капитал» TPAY — облако со стрелкой, TBEU — евро-сертификат; у FinEx — 22 разных иконки), у части УК («Первая» `logoam11.png` ×17, «Альфа Капитал» `RU000A100Q4.png`, «ВИМ» `vimlick.png`, «АТОН» `RU000A102XZ.png`) — логотип УК; 10 фондов «Первой» и 23 «Альфы» вообще не в справочнике T-Invest. Требование владельца: **у всех фондов одной УК один и тот же логотип УК**.
* api (готово): `public/data/uk_logos.json` `{updated, source, funds: {TICKER: "УК"}, uk: {"УК": {logo, logo_color, source, group, file}}, bonds_issuer: {SECID: {logo, logo_color}}}`; `source` УК — `"table"` (явная таблица `UK_LOGO_SOURCES` в `core/analytics/uk_logos.py`) | `"common"` (общий логотип ≥ 2 фондов УК) | `null` (логотипа нет: `logo`/`logo_color` = `null`, сайт показывает единую монограмму УК); `group: true` — логотип банковской группы УК (курируемый алиас), не самой УК. **`file`** — путь относительно `web/` (`img/uk/<slug>.svg|png`, svg приоритетнее) к файлу, который владелец положил вручную; сборщик находит его по `slug(УК)` и пишет в `uk[УК].file`, иначе `null`. **Приоритет для `logo.js`: `file` → CDN `logo` → монограмма.** `slug` — транслит имени УК: «Альфа Капитал» → `alfa-kapital`, «Райффайзен» → `rayffayzen`, «ААА» → `aaa` (функция `slug` в `core/analytics/uk_logos.py`; список slug-ов — в `uk_logos.json`, ключ `uk` не содержит slug, считается тем же правилом). Файл картинки — как в остальных файлах, `https://invest-brands.cdn-tinkoff.ru/<logo без .png>x160.png`. Шаг сборщика `--only uk_logos` (default=False, после `tinvest_bonds`), читает уже собранные файлы.
  Итоговая таблица «УК → логотип»: Т-Капитал → `tcs2.png` (акция T); Озон → `ISSUANCEOZON.png` (акция OZON); МКБ → `RU000A0JUG31.png` (акция «МКБ»); АТОН → `RU000A102XZ.png`; Первая → `logoam11.png` (common ×17); Альфа Капитал → `RU000A100Q4.png` (common ×4); ВИМ Инвестиции → `vimlick.png` (common ×3); **логотип группы** (`group: true`): БСПБ → `RU0009100945.png` (акция «Банк Санкт-Петербург», BSPB), РСХБ → `RU000A0JTVJ2.png` (облигации «Россельхозбанк»), Промсвязь → `RU000A101U38.png` (облигации «Промсвязьбанк», знак «ПСБ»). Без логотипа (монограмма; владелец может положить `web/img/uk/<slug>.svg|png`): FinEx, ITI FUNDS, ААА, АК БАРС, БКС, Восток-Запад, Доверительная, ДоходЪ, Ингосстрах, Контрада, М-Консалтинг, Открытие, Райффайзен, Ренессанс Капитал, Солид, Финам, Финстар (в акциях/облигациях T-Invest нет эмитента этих групп; «Солид-Лизинг» и «Ренессанс Страхование» — другие компании без подтверждённой связи, не использованы).
* api (готово): покрытие облигаций. `bonds_issuer` — облигации `screener_bonds.json` без записи в `tinvest_bonds.json`, получившие логотип эмитента: эмитент = короткое имя скринера до первой цифры («ВТБ Б1-295» → «ВТБ Б»); применяется при ≥ 2 облигациях с логотипом у того же ключа и ровно одном логотипе. Покрытие 1491 → 1755 из 2692 (+264). `logo.js` для облигации: `tinvest_bonds[SECID]`, затем `uk_logos.bonds_issuer[SECID]`.
* site: `logo.js`: для `kind = "fund"` логотип/монограмма берутся **по УК фонда** (`uk_logos.json`), иконки продуктов из `tinvest_etfs.json` для фондов не используются; `title` = название УК; в скринере фондов и во всех местах, где есть значок фонда (поиск, страница бумаги, популярные, «Как повторить» в индексах, «Мой портфель»), — одинаковый логотип у фондов одной УК.

## НПФ `/npf` (ветка `feature/npf-section`)

Данные и расчёты — `api`; страница (`#/npf`, вкладки Рынок / Фонд / Сравнение фондов / Бумаги и эмитенты / Данные и методика) — `site`. UI не считает финансы: все числа берёт из `web/lib/npf.js` (инвариант 3). Источник — приложение «Монитор портфелей НПФ» владельца проекта (раскрытие НПФ и Банк России); обновление **вручную** (`python -m scripts.import_npf <html>`), `meta.json.built` / `monitorUpdated` — даты сборки и обновления структуры. Методика 1:1 с исходным приложением: **АУМ** — активы до вычета обязательств (`≈` при оценке, `est`); **СЧА** — только подтверждённая (иначе `null`); доли — % от АУМ (0–100); срез месяца — последний внутри календарного месяца, пропуски не заполняются; «взвешенно» — по АУМ, «простое» — среднее по фондам. Деньги в рублях, доли в процентах.

### Файлы `public/data/npf/` (каждый ≤ 3 МБ — запас под лимит ответа Object Storage в API Gateway)

Грузятся `loadNpf` по `manifest.json`: `{built, monitorUpdated, files:[{name, part, bytes, records, sha256}]}`. `part`: `meta` | `names` | `pages` | `srcs` | `notes` | `struct` | `marketQuarters` | `comp` (куски `comp-NN.json` — подряд идущие записи, порядок как в исходной базе; склеиваются по порядку manifest). Минифицированный JSON, вывод детерминирован. **Целостность:** `sha256` — для CI и целостности репозитория (проверяет `tests/test_npf_import.py`), на клиенте НЕ проверяется. Клиент (`loadNpf`) сверяет `records` каждого куска с фактической длиной (для `meta` — число фондов) → при расхождении ошибка «НПФ: файл X устарел или повреждён, обновите страницу»; кусок запрашивается как `<имя>?v=<первые 8 символов sha256>` (кэш не подмешивает старые куски; `manifest.json` — без версии, `cache: 'no-cache'`); ≤ 4 запросов одновременно; битый JSON (в т.ч. HTML шлюза со статусом 200) → «НПФ: <файл> — некорректный JSON»; при первой ошибке остальные запросы отменяются (`AbortSignal`), кэш `getNpf` сбрасывается; параллельные `getNpf` делят один набор запросов. Импорт (`scripts/import_npf.py`) пишет только свои файлы (`manifest.json`, `meta|names|pages|srcs|notes|struct.json`, `comp-NN.json`), отказывается работать в непустой папке без `manifest.json`, пишет атомарно (временная папка рядом, `manifest.json` последним), проверяет формат дат `YYYY-MM-DD`, числовые типы `t/nav/li/rep/value/qty/доли/sum` и `funds[].url` (только `http(s)://`).

| Файл (≈ байт) | Что внутри |
|---|---|
| `meta.json` (0,7 МБ) | `built`, `monitorUpdated`, `classes[17]` `{n, c(цвет), s(коротко)}`, `sectors[20]` `{n,c}`, `funds[33]` `{id,name,note,mid,url,comp(0/1),arch(0/1)}`, `labels`, `issues`, `sectorNote`, `aumNote`, `isins`, `issuers`, `groups` (эмитенты/контрагенты, str), `inst[18016]` = `[имя, isin, эмитент, класс, сектор, группа]` (индексы в `names`/`isins`/`issuers`/`classes`/`sectors`/`groups`) |
| `names.json` 0,86 · `pages.json` 0,58 · `srcs.json` 0,28 · `notes.json` 0,86 МБ | словари строк (индексы из `comp`/`struct`/`inst`) |
| `struct.json` (0,77 МБ) | отчёты о структуре: `{f, k(0/1), d, r:[класс, доля%,…], sr:[строка-метка, доля, класс или -1,…], sum, src, nt, rv?, is?}` |
| `comp-01…04.json` (по ≤ 2,5 МБ) | срезы составов: `{f, k, d, r:[инструмент, стоимость ₽, количество|null, страница,…], c:{класс: ₽}, s:{сектор: ₽}, t(итог ₽), st(статус сверки итога), n:[примечания], nl, src, nav?, li?, rep?, e?(оценка), nf?(нет полного АУМ), agg?, pub?}`; `f` — индекс фонда, `k` — 0 резервы / 1 накопления |
| `market-quarterly.json` (`part: marketQuarters`, необязательный) | квартальные срезы Банка России `[{date, funds:[{id,name,assets,reserves,accum}]}]`. Суммы в рублях, пропуски — `null`. Обновление из книги квартальных срезов командой `python -m scripts.import_npf_market "<xlsx>"`. Импорт HTML сохраняет этот файл и его запись в манифесте. |

### `web/lib/npf.js` — экспорты

Константы и мелкие помощники: `KN` (`['Резервы','Накопления']`), `KNL`, `RES = 16`, `OFZ = 0`, `dmy('2026-03-31') → '31.03.2026'`, `monthLabel('2026-03') → 'мар 2026'`, `shortName(name)` (без «НПФ», ««»»). `kind`: `0 | 1 | 'all'`; `src`: `'comp'` (расчёт по составу) | `'struct'` (отчёт о структуре); `grp`: `'class'` | `'sector'`; `month`: `'YYYY-MM'` (null → выбор по умолчанию, как в исходном приложении; при смене kind/src UI передаёт null). Ниже `ix` — результат `buildIndex`.

**Загрузка**
* `loadNpf({fetchImpl, base = DEFAULT_DATA_BASE, onProgress}) → Promise<db>` — manifest → куски, `onProgress({file, loaded, total})` (байты по manifest), ошибка при HTTP ≠ 2xx. `db` — исходная база (ключи `built, monitorUpdated, classes, sectors, funds, names, isins, issuers, pages, inst, groups, srcs, notes, labels, issues, comp, struct, sectorNote, aumNote`).
* `getNpf(opts) → Promise<ix>` — `loadNpf` + `buildIndex` с кэшем в памяти (сбой не кэшируется); `clearNpfCache()`.
* `buildIndex(db) → ix` `{db, F (funds), CL (classes), SEC, INST, struct, months (все 'YYYY-MM' по возрастанию), compBy, structBy, compM, structM}`.

**Доступ**: `fundKinds(ix, fi)`, `fundSKinds(ix, fi)` (виды средств с составом / структурой), `kindsOf(ix, fi, kind, src)`, `combine(ix, parts)`, `rowsOf(ix, o)`, `groupSum(rows, key)`, `posKey(row)`, `isIsin(s)`, `monthComp(ix, fi, kind, m)`, `lastComp(ix, fi, kind, m)` (не глубже 12 мес.), `sharesComp(o, grp) → {индекс: %}`, `compAt(ix, fi, kind, date)`, `structAt(ix, fi, kind, date)`, `sharesAt(ix, fi, kind, src, grp, date)`, `fundDates(ix, fi, kind, src)`.

**Рынок**

В режиме `struct` суммы берутся из годовой (`yields.json`) и квартальной отчётности Банка России. Для топа и общего объёма берутся все фонды с положительной суммой по выбранному виду средств. «Вместе» означает сумму резервов и накоплений. Для структуры по каждому фонду и виду средств сумма на конец периода умножается на долю класса из отчёта фонда на ту же дату. Объёмы классов суммируются, а для долей делятся на объём средств, для которых есть структура. График показывает только даты, где удалось сопоставить данные. Рейтинг доступен и за более ранние периоды без данных структуры.

* `marketMonths(ix, kind, src) → [{month, count}]`.
* `marketOverview(ix, {kind=0, src='struct', month=null}) → {kind, src, month, avail:[{month,count}], rows, withSh, withAum, totAum, wn, wa, weighted[17], simple[17], usedCols[17], maxSh, top}`. `aum` в строках и `totAum` в итогах — объём выбранных средств по отчётности (`struct`) или АУМ по составам (`comp`). `wa` — объём для взвешенной структуры. У строки отчётности `coveredAum` — объём с раскрытой структурой, `i` отсутствует для фонда вне мониторинга. Топ — до 12 фондов по объёму. При `month=null` в режиме `struct` выбран последний отчётный период.
* `sortMarketRows(ix, rows, {sort:'aum'|'name'|индекс класса, dir:1|-1})`.
* `marketSeries(ix, {kind, src='comp', mode:'share'|'value', from}) → {cols:[{month, n, aum, v:{класс: % | трлн ₽}|null}], used:[классы]}` — график «Структура рынка во времени». По умолчанию `comp` показывает месяцы с декабря 2020 года (пропуск при `n < 3`), а `struct` — все отчётные даты с сопоставленной структурой.

**Фонд**
* `fundView(ix, {fi, kind, src, grp, idx}) → {fi, fund, kind, src, grp, isComp, dates, idx, date, cur, sr, sh, prevSh, prev, rows, pos, kpi, notes, coverage:{comp:[{kind,from,to,count}], struct:[…]}, tabs:{holdings, issuers, recon}, kinds:{comp, struct}}` — нормализует вход (нет состава → `struct`; `all`+struct → comp; нет дат → подставляет доступный вид; `idx` вне диапазона → последняя дата). `kpi` для состава: `{aum, est, nav|null, navLabel, agg, deltaPct, deltaAbs, hasPrev, ofzValue, ofzShare|null, top5Share, nPositions, nRows}`; для структуры: `{biggestClass, biggestShare, ofz, corp, stocks, sum, rv, lastAum, lastAumDate}`. `rows`/`pos` (строки активов и позиции, сгруппированные по ISIN) — только для состава.
* `mixList(ix, view) → [{i, cat, share}]` (кольцо «Структура на дату»), `fundChanges(ix, view) → [{i, cat, delta п.п.}]` (топ-6), `fundStructureSeries(ix, view, {stack:'share'|'value'}) → {cols:[{date, v}], used}`, `fundVolumeSeries(ix, view, {metric:'aum'|'nav'}) → {xs, series:[{k,name,v}], scale, unit, max}`.
* Вкладки: `fundHoldings(ix, view, {q, cat, sort:'desc'|'asc'|'name'}) → {list, total, sum}` («Состав»); `fundIssuers(ix, view) → {list:[{g,name,value,n,cls}], top10}`; `fundCompareDates(ix, view, {from, to}) → {from, to, ca, cb, rows:[{i,cat,a,b,valA,valB}], maxDelta}`; `fundRecon(ix, {fi, kind, month}) → {supported, comp, struct, rows:[{i,cat,a,b,diff}], srRows, history:{xs,v}|null}`; `structSourceRows(ix, structRecord)`; `fundSources(ix, fi) → {comps, structs, stats}`.

**Сравнение**: `defaultCompareFunds(ix, kind, asOf='2026-03')`, `compareFunds(ix, {funds, kind, metric:'aum'|'0'…, src, month}) → {funds, src, metric, xs, series:[{fi,name,v}], month, bars:[{fi, sh, dt}], used}` (метрика `'aum'` — только по составу, млрд ₽; иначе доля класса, %).

**Бумаги и эмитенты**: `instKey(ix, it)`, `monthHoldings(ix, kind, m)`, `securitiesMonths(ix, kind)`, `securitiesOverview(ix, {kind, month, q}) → {avail, month, nFunds, total, groups:[{id,name,value,nFunds,cls}], instruments:[{key,it,name,isin,issuer,cls,sec,g,value,nFunds}], historical}` (UI показывает первые 60), `securityDetail(ix, {kind, month, sel:{t:'g'|'i', id}}) → {title, rep, kindLabel, month, total, totalShare, holders, nHolders, instruments, xs, series, maxTotal, maxMonth, first, last} | null`, `searchGlobal(ix, q) → {funds:[{i,fund}], groups:[{i,name}], insts:[{it,key,name,isin,cls}]}` (от 2 символов; 6/7/8 результатов).

**Данные и методика**: `dataOverview(ix, kind) → {built, monitorUpdated, nFunds, nWithComp, nWithStruct, nComp, nCompRows, nStruct, nStructReview, nInstruments, nGroups, from, to, sectorNote, aumNote, months, coverage:[{fi, cells:[{month, v:'both'|'comp'|'struct'|null}]}]}`, `structureTable(ix)`, `aumTable(ix)` (строки для CSV).

### Карта «раздел страницы → функции»
**Арифметика для UI (`web/lib/npf.js`; все возвращают `null` при делении на 0 / нечисловых аргументах — UI показывает «—»):**
- `rowShare(value, aum) → number|null` — доля строки от АУМ, %: `value/aum·100`; `null` если `aum` не конечное число > 0 или `value` не число.
- `groupShare(items, aum) → number|null` — доля суммы набора (элементы — числа или объекты `{value}`) от АУМ, %.
- `topShare(list, n, aum) → number|null` — доля первых `n` элементов списка (уже по убыванию `value`) от АУМ, % (топ-5, топ-10 эмитентов).
- `compareDelta(a, b) → {abs, pct}|null` — изменение АУМ/стоимости `a → b`: `abs = b−a` (₽), `pct = (b/a−1)·100` (`null` при `a = 0`); `null`, если `a` или `b` не число.
- `diffOf(a, b) → number|null` — разность `b−a` (п. п. долей или ₽ стоимостей).
- `barFrac(value, max) → number|null` — длина столбика `|value|/max`, 0…1 (`null` при `max ≤ 0`).
- `reconFlag(diff, threshold = RECON_THRESHOLD) → {diff, abs, flag}|null` — `flag = |diff| ≥ threshold` (порог `RECON_THRESHOLD = 2` п. п.).
`securityDetail` для эмитента/бумаги, которых нет ни в одном составе, возвращает пустую карточку (`xs: []`, `holders: []`, `first/last/maxMonth: null`), а не бросает исключение.

Рынок: `marketOverview` + `sortMarketRows` + `marketSeries`. Фонд: `fundView` → `mixList`/`fundChanges`/`fundStructureSeries`/`fundVolumeSeries` (Обзор), `fundHoldings`, `fundIssuers`, `fundCompareDates`, `fundRecon`, `fundSources`. Сравнение: `compareFunds`. Бумаги и эмитенты: `securitiesOverview`, `securityDetail`; поиск в шапке — `searchGlobal`. Данные и методика: `dataOverview` (+ тексты методики — из исходного приложения, `site`). Переключатель вида средств — параметр `kind` везде. Загрузка при первом заходе на `#/npf`: `getNpf({base: DATA_BASE, onProgress})` (≈ 13 МБ; показать индикатор). Режим рынка по отчётам о структуре дополнительно загружает `yields.json` через общий кэш рейтингов. Эталоны чисел — `tests/web/npf.test.mjs`.

### Рейтинги: доходность и активы по годам (`public/data/npf/yields.json`, вкладка «Рейтинги» + карточка на странице фонда)

Источник — отчётность Банка России по НПФ, годовые данные 2013–2025 (xlsx владельца проекта «Данные 1.xlsx»; ручной импорт `python -m scripts.import_npf_yields "<xlsx>"`, нужен `openpyxl` из `requirements-dev.txt`, в runtime не нужен). Файл не входит в `manifest.files` и не затрагивается `import_npf.py` (тот переносит раздел `manifest.yields` как есть); `manifest.json` → `"yields": {name, built, bytes, records, sha256}` (`records` = число фондов; `sha256` проверяет CI, на клиенте — только `records` и `?v=<sha256[:8]>` в URL).

Формат (минифицирован, детерминирован, ≤ 3 МБ; сейчас ≈ 165 КБ): `{built, source:"Банк России, данные по годам", years:[2013..2025] (подряд), metrics:{<ключ>:{label, unit, kind}}, funds:[{id, name, matched, rows:{"<год>":{assets, reserves, y_res_net, y_res_gross, y_res_calc, accum, y_acc_net, y_acc_gross, y_acc_accounts}}}]}`. Деньги — **в рублях** (в xlsx тыс. руб. × 1000), доходность — **% годовых**, отсутствующее — **`null`, не 0**. `kind` метрики: 0 — резервы, 1 — накопления, `null` — весь фонд. Метрики: `assets` — активы фонда; `reserves`/`accum` — пенсионные резервы/накопления; `y_res_net|gross|calc` — доходность размещения резервов за вычетом вознаграждения / до вознаграждения / по средней расчётной ставке; `y_acc_net|gross|accounts` — то же для накоплений (`accounts` — по счетам застрахованных лиц). По годам: `calc` и `accounts` — только 2024–2025; `gross` — с 2017; в 2013–2016 в источнике одна доходность «с начала года» — записана как `net` (методика не раскрыта, подписывать осторожно). Фонды: сначала 33 фонда из `meta.json` (`matched:true`, `id` и порядок как в meta, `name` из meta), затем закрытые/объединённые (`matched:false`, `id` вида `x-<slug>`, `name` вида «НПФ «Ядро»»; в старых листах бывают два юрлица с одним названием — АО и НО/старый НПФ, второе записано отдельной записью `…-ne-ao`). Сопоставление — нормализованное «ядро» названия + ручные словари `ALIASES`/`DROP_ROWS` в скрипте. Правила очистки: «-»/пусто/текст → `null`; сумма резервов/накоплений 0 → `null`, доходность без суммы (в отчётности там 0) → `null`; доходность вне −100…+200 % → `null` с предупреждением; итоговые строки и сноски пропускаются; фонд-год без единого числа не пишется. Ряд фонда не обязан быть непрерывным: у 15 из 33 фондов данные только с года появления.

Дополнения к формату (импортёр `scripts/import_npf_yields.py`):
- **ALIASES** — ручной словарь «нормализованное название → id фонда meta». «Гефест» → `psb` (у ПСБ в `meta.json` сказано, что исторические отчёты содержат название «Гефест»): ряд ПСБ — 2013–2025, годы не пересекаются. Если алиас и основное название фонда встретятся в одном году — не сливаются (WARN, отдельная запись `x-…`).
- **Заглушки-нули**: `y_res_net == 0.0` и `y_res_calc == 0.0` при ненулевых суммах — «0» источника, а не результат (Авиаполис и Атомгарант 2024 при резервах 2 и 20 млрд; крошечные фонды 2013–2015). Импортёр пишет `null` + WARN; ненулевые значения не трогает. Доходность вне −100…200 % — тоже `null` + WARN (прежняя логика).
- **PREDECESSORS** (`id → [id предшественника]`) — явный необязательный словарь в импортёре, **сейчас пуст**: предполагаемые преемственности (Внешэкономфонд→ВЭФ.Жизнь, Ренессанс пенсии→Пенсионные решения, Нефтегарант→Эволюция, Сафмар→Достойное будущее и др.) не сливаются на догадке, а ждут подтверждения владельца. Если словарь заполнен, у фонда в `yields.json` появляется `funds[].prev: [id…]`; пока пуст — поля `prev` нет. id должны существовать в наборе; пересечение лет — WARN (при склейке побеждает сам фонд).

Загрузка и расчёты (`web/lib/npf.js`, чистые, без DOM; `ix` первым аргументом; отдельно от `getNpf`, грузится лениво при первом открытии вкладки «Рейтинги» или карточки фонда — один запрос ≈ 165 КБ):
- `loadYields({fetchImpl, base}) → Promise<yields.json>` — читает `manifest.yields`, `?v=<sha256[:8]>`; ошибки: «НПФ: <файл> — HTTP N», «… — некорректный JSON», «НПФ: файл X устарел или повреждён, обновите страницу» (нет раздела `yields` / `records` не совпал). `getYields(opts)` — то же с кэшем в памяти (ошибка сбрасывает кэш), `clearYieldsCache()`.
- `attachYields(ix, yields) → ix` — кладёт данные в `ix.yields`; без него все функции ниже возвращают пустой результат (`[]`/`null`), не бросают.
- `rankingYears(ix) → number[]` — годы с данными, **по убыванию** (для селектора года; по умолчанию — первый). `rankingMetrics(ix) → [{key,label,unit,kind}]`.
- `rankingRows(ix, {year, kind='all', metric='yield_net', order='desc', onlyMatched=false, minAssets=0}) → [{rank, id, name, matched, value, assets, share, prevRank, rankChange, row, kindEff, partial}]`. **`minAssets`** (₽, по умолчанию 0): фонды с суммой, соответствующей метрике (ПР / `y_res_*` / `reserves` — резервы, ПН / `y_acc_*` / `accum` — накопления, 'all' и `assets` — активы), ниже порога не ранжируются; `rank` (и `prevRank`) считаются после фильтра, `share` — по-прежнему от суммы активов ВСЕХ фондов года. **`kindEff`/`partial`** — одинаковы во всех строках (для подписи в UI; для пустого списка берите `metricInfo`/`avgYield`): `kindEff` — какой вид средств реально использован: `0|1|'all'`, у сырых `y_res_*` → 0, `y_acc_*` → 1, у `assets|reserves|accum` → `null`; `partial` = true, если при 'all' метрика считается лишь по части фонда (`yield_calc` — только ПР, `yield_accounts` — только ПН). `kind`: 0 | 1 | 'all'. `metric`: либо ключ yields.json (`y_res_net` … `y_acc_accounts`, `assets`, `reserves`, `accum` — `kind` игнорируется), либо общий `yield_net|yield_gross|yield_calc|yield_accounts|amount`, зависящий от `kind` (0 — резервы, 1 — накопления, 'all' — смесь, взвешенная по резервам/накоплениям; `amount` при 'all' = резервы + накопления). Фонды без значения в список не попадают. Места с ничьими 1,2,2,4 (при равном значении выше фонд с большими активами); `order:'asc'` — от меньшего. `share` — доля активов фонда в сумме активов **всех** фондов года (независимо от `onlyMatched`), %; `null` без активов. `prevRank` — место при тех же параметрах в предыдущем календарном году (`null`, если года/фонда там нет), `rankChange = prevRank − rank` (> 0 — поднялся, UI показывает ▲/▼/—). `row` — вся строка года фонда (для доп. колонок).
- `metricInfo(metric, kind) → {kindEff, partial}`; `MIN_ASSETS_RANK = 100e6` (₽, порог карточки).
- `yieldHistory(ix, fundId, metric='y_res_net', {kind}) → [{year, value|null}]` — по всем годам набора по возрастанию, `null` — пропуск (линию в графике рвать); `[]` для неизвестного фонда.
- **Склейка по `prev`**: `attachYields` строит для каждого фонда ряд (`ix.yields.hist`), дополненный годами предшественников из `funds[].prev` (цепочкой, свой год важнее; цикл безопасен). `yieldHistory` и `fundYieldCard` используют склеенный ряд (карточка может взять последний год у предшественника; место ищется по id, под которым строка лежит в рейтинге); `rankingRows`/`avgYield` работают по исходным id и не склеивают.
- `fundYieldCard(ix, fundId, {minAssets=MIN_ASSETS_RANK}) → null | {id, name, year, latest, stale, assets, reserves, accum, res:{net, gross, calc, rank, of, median, diff}|null, acc:{net, gross, accounts, rank, of, median, diff}|null}` — последний год, где у фонда есть доходность; `stale` — это не последний год набора (подписать год явно); `rank/of/median` — по доходности «за вычетом вознаграждения» среди всех фондов года, `diff = net − median` (п. п.).
- `avgYield(ix, {year, kind='all', metric='yield_net', onlyMatched=false, minAssets=0}) → {weighted, simple, n, weight, kindEff, partial}` (`kind: null` = 'all'; `minAssets` — как в rankingRows, влияет и на простую, и на взвешенную; `kindEff/partial` — как выше) — средняя по рынку: взвешенная по резервам (ПР) / накоплениям (ПН) и простая по фондам; `null` при отсутствии данных или нулевых весах. Параметра `weighted` нет — возвращаются обе.

Как строить UI (`site`): вкладка «Рейтинги» — селекторы года (`rankingYears`), вида (`kind`), метрики (доходность за вычетом / до вознаграждения / расчётная / по счетам — `yield_*`, или активы/резервы/накопления — `assets|amount`), порядок, переключатель «Только 33 фонда» (`onlyMatched`); таблица `rankingRows` (место, ▲▼ по `rankChange`, фонд, значение «% годовых»/₽, активы, доля рынка), сверху «Средняя по рынку» из `avgYield` (взвешенная и простая — подписать обе); `calc` и `accounts` есть только за 2024–2025 — для других лет таблица пуста («нет данных за год»), не нули. Для `matched:true` строка ведёт на страницу фонда, для остальных — без ссылки (закрытый/объединённый фонд). Карточка доходности на странице фонда: `fundYieldCard(ix, meta.funds[fi].id)` (id в yields.json = `funds[].id` из meta) — «Доходность за <year>: ПР X %, ПН Y %; место N из M; медиана Z %; ±D п. п. к медиане» + мини-график `yieldHistory` (пропуски — разрывы); при `null` карточку не показывать. Подпись на вкладке: данные годовые (Банк России), методика доходности в 2013–2016 отличается от более поздних лет; не инвестиционная рекомендация.


## Бегущая строка главной: `public/data/macro.json` (api, сборщик; ветка `feature/home-v4`)

Источник `macro` в `scripts/collect_data.py` (kind `"macro"`, `default=True`, в ежедневном «Сборе»; после рядов ЦБ).
Формат: `{"updated": ISO, "source": "Банк России, ISS MOEX", "items": [{"id","label","value","unit","prev","change","change_kind","as_of","source","stale"}]}`.
`stale` — `true`, если `as_of` старше порога (ежедневные показатели > 5 календарных дней, `inflation` > 70 дней; считается при каждом сборе, в т. ч. для записи, перенесённой из прежнего файла при сбое): UI такие позиции **скрывает**.
`value`/`prev` — числа, `change` — число (округл. 2 знака) или `null`, `change_kind`: `"pp"` (разность в п. п.) | `"pct"` (% к предыдущему),
`as_of` — `YYYY-MM-DD` даты значения. Порядок и `id`:

| id | что | unit | change |
|---|---|---|---|
| `key_rate` | ключевая ставка ЦБ | `%` | pp к предыдущему значению ставки (не к вчера) |
| `ruonia` | RUONIA | `%` | pp к предыдущему дню |
| `usd`, `eur`, `cny` | официальный курс ЦБ за **1** единицу (юань приведён: номинал 10 учтён) | `₽` | pct к предыдущей дате курса |
| `imoex` | индекс Мосбиржи, закрытие (ISS, `engines/stock/markets/index`) | `пт` | pct |
| `gold` | учётная цена золота ЦБ (`cbr_gold.json`) | `₽/г` | pct |
| `inflation` | годовая инфляция, % г/г (CBR `MainInfoXML`, `as_of` — 1-е число месяца) | `%` | pp к прошлому значению из прежнего файла (первый запуск — `null`) |

Устойчивость: сбой одного показателя — берётся запись из прежнего файла (старый `as_of`), нет прежней — показатель отсутствует (сайт
рисует то, что есть); если свежих показателей < 3 — источник в `status.json` `ok:false`, файл не трогается.

`inflation`: `change` пересчитывается только при `as_of` новее прежнего; иначе сохраняются прежние `prev`/`change`.

**Лёгкий файл облигаций** `public/data/bond_quotes.json` (шаг `screener_bonds`, пишется вместе со `screener_bonds.json`):
`{"updated": ISO, "source": "ISS MOEX", "items": {"SECID": {"price_pct", "price_rub", "facevalue", "yield", "maturity_date"}}}` — только ОФЗ (TQOB, ≈60) с ценой
и доходностью; `price_pct` — % номинала, `facevalue` — текущий номинал, ₽ (ISS `FACEVALUE`; у большинства 1000, у части выпусков 10000, у амортизируемых/индексируемых иной),
`price_rub` — чистая цена в рублях = `price_pct × facevalue / 100`, округление до копеек (считает сборщик; UI не пересчитывает; без номинала — `null`,
тогда показывать `price_pct`), `yield` — доля годовых, `maturity_date` — `YYYY-MM-DD`. Для плашек «Популярных» читать его, а не весь `screener_bonds.json`.
`screener_bonds.json` `data[]` тоже получил `facevalue` (текущий номинал в валюте номинала; в старых снимках поля нет).

Данные для плашек «Популярных» без ISS-запроса: цена/доходность облигации — `screener_bonds.json` `data[]` (`secid`, `price_pct` — % номинала,
`nkd` — ₽, `yield` — доля, `maturity_date`, `duration_days`, `coupon_pct`); `ret_6m` (доля) — `symbol_stats.json` `items[SECID].ret_6m`
(у YDEX история склеена с YNDX — `TICKER_PREDECESSORS` в сборщике).

## Главная v4 (ветка `feature/home-v4`) — героя и «От идеи до портфеля» заменяет «Главная v6» ниже
- **Лента** `#home-tape`: `public/data/macro.json` (`items[{id,label,value,unit,change,change_kind}]`, порядок key_rate, ruonia, usd, eur, cny, imoex, gold, inflation). Нет файла или показателя — запасной вариант из key_rate/ruonia_rate/cbr_gold/indices (IMOEX — доходность за год); чего нет нигде — не показывается (без прочерков).
- **Популярные**: акции и фонды — изменение за день (marketdata ISS) и вид бумаги; облигация — «Цена 508,43 ₽ / Доходность 16,5 %» из `bond_quotes.json` (`price_rub` — готовая чистая цена в ₽, UI не пересчитывает; `price_rub: null` — «Цена 50,84 % ном.» из `price_pct`); нет данных — мелкое «нет данных».

## Блог: `public/data/blog.json` (api; импорт `python -m scripts.import_blog "<html владельца>"`, ветка `feature/blog-home-fixes`)
Данные не от сборщика: обновляются вручную из присланного владельцем html (исходник в репозиторий не кладём), импорт детерминированный.
```
{"updated": "YYYY-MM-DD", "source": "FinServ",
 "topics": [{"id": "fx", "label": "Валюта"}, ...],            // фильтры каталога, без «Все»: fx, bonds, stocks, futures, companies, literacy
 "posts": [{                                                  // порядок как в каталоге источника
   "slug": "currency-2026-11",                                // из якоря ссылки карточки; адрес статьи — `#/blog/<slug>`
   "title", "description",                                    // заголовок и описание карточки (чистый текст)
   "topic": "fx", "topic_label": "Валюта",
   "date_label": "16–22 ноября 2026",                         // строка как в источнике; у литературных материалов и «Итоги 2025 года» — "" или своя подпись
   "featured": true,                                          // ровно у одного поста (первая карточка, широкая)
   "cover": {"file": "img/blog/<slug>.webp",                  // путь от web/; кадр 512×301 (рынок) или 627×369 (грамотность), ≤ 60 КБ, ≈1.7:1
             "sheet": "cover"|"literacy", "x": "0%", "y": "12%"},  // исходные координаты спрайта (web/img/blog/{sheet}-sheet.webp) — запасной вариант
   "lead": "…",                                               // deck, чистый текст
   "figures": [{"label": "Доллар США", "value": "82,1911 ₽"}],// 3 ключевые цифры (блок .figures источника), готовые строки
   "body_html": "<p>…</p><p>…</p>",                           // безопасный html, вставлять как innerHTML
   "sources": [{"title": "Минфин России · результаты аукционов ОФЗ", "url": "https://…" | null}],  // null — источник без ссылки (закон и т.п.): показывать текстом
   "read_min": 1}]}                                           // ceil(слов в lead+body / 200), ≥ 1
```
`body_html`: allowlist тегов `p h2 h3 h4 ul ol li table thead tbody tr th td caption a strong em b i sup sub br blockquote figure figcaption span div`;
`class` — только `note num muted table-wrap`; стилей, `script`/`style`/`on*`/`javascript:`/`data:` нет; `href` — только `https://` или `#`; внешние ссылки уже с `rel="noopener noreferrer" target="_blank"`.
Сейчас в текстах только `<p>` (таблиц, картинок и заголовков внутри статей нет). Валидация при импорте: 13 постов, уникальные slug, непустые заголовок/описание/лид/текст, ссылки только https, нет опасной разметки.
Обложки: кадры нарезаны по координатам CSS-спрайта (`left=(W−cw)·x`, `top=(H−cw/1.7)·y`), перекодированы в webp (q≤82); у пар постов с одинаковой обложкой (credit: кредит/страхование жизни, reserve: подушка/ПДС, stocks: акции/ИИС) файлы идентичны.

## Главная v5 (ветка `feature/blog-home-fixes`)
- **«База знаний» → «Блог» везде**: шаг 01 «Узнать — Блог» (ссылка `#/blog`, без «Скоро»), плитка героя «Блог» с тремя фото-миниатюрами (`.ov-cv`), карточка «Куда дальше» «Блог» (`nx-learn.jpg`, «Обзоры рынков и разборы по финансовой грамотности»), лента телефона, sr-only. Экран шага — мини-каталог (`.kb-f` крупная карточка + две `.kb-m`) с обложками первых трёх постов `blog.json` (`V.blog`, обложки подставляет `coverEl` из page-blog.js вместо заглушек `[data-cover]`); нет файла — тот же экран без фото.
- **(устарело, см. v6) Первый шаг**: при входе активен шаг 01. `createCycle` крутит экраны только пока блок виден (IntersectionObserver): пока блок не доскроллили, шаги не меняются; при первом появлении отсчёт идёт с шага 01.
- **Плашек** `#jr-c1/#jr-c2` («итог», «CAGR» и т. п., строка `.jcs`) нет: ни разметки, ни CSS, ни ячеек `c1/c2` в `JOURNEY`. В герое плавающих плашек тоже нет; плашка «Скоро · пример экрана» — в потоке экрана.
- **Телефон** в герое (виден от 1280): компактный (≈116×204 px), только чуть заходит на правый край окна (≈18 px по горизонтали, закрывает лишь рамку и поле крайних плиток, содержимое и курсор — нет); верх телефона — между серединой и нижней третью окна (≈52 %), низ выходит за низ окна на ≈16 px. Резерва под ним нет: `.show` без нижнего отступа, `.scr` с обычным padding; сетка героя `align-items: end`, нижний отступ секции 24 px, поэтому от низа окна/телефона до низа секции не больше 24 px; `min-height` героя снят.
- **Окно шага** (`.jwin`) — как экран MacBook: пропорции 16:10 (от 1101 px; уже — по содержимому), ширина ≤ 680 px, в шапке слева три точки macOS (`.dots`, `aria-hidden`, #FF5F57 / #FEBC2E / #28C840, ⌀ 11 px, шаг 7 px). Экраны всех 6 шагов одной высоты: панели стопкой в одной ячейке grid, содержимое — flex/grid, последний блок упирается в низ (график/таблица/столбцы растягиваются), текст не обрезается. Тёмная карточка `.dk` растянута на высоту списка шагов (`.jgrid { align-items: stretch }`): её низ = нижняя линия после шага 06; окно центрировано, кнопка паузы — в нижнем поле карточки.
- **Экран «Бэктест»**: просадка упомянута один раз — красная метка на кривой графика («Макс. просадка −XX % · год», значение и дата дна из отчёта `drawdowns.top[0]`); в таблице показателей — CAGR, волатильность, Шарп (все из отчёта `portfolios.json`, UI не считает); `.dd-cap` и строки просадки в таблице удалены.
- **Затемнение героя** — как в tabs.html владельца: `linear-gradient(100deg, rgba(50,63,72,.94) 0%, rgba(50,63,72,.7) 34%, rgba(50,63,72,.12) 72%, rgba(50,63,72,0) 100%)` (`--hx-ov` = 50,63,72), без радиальных слоёв; на ≤1100 px — вертикальное. Читаемость держит усиленный многослойный text-shadow у эйброу, заголовка, лида и списка. Контраст по пикселям (фон вместе с тенью): ≥ 4,5 на 1024; на 1440/1920 в светлой части фото около 3,3–4 между глифами (порог теста 3,0, как для крупного текста) — градиент владельца не менялся.
- **Популярные**: облигация — «Цена 508,43 ₽ · Доходность 16,5 %» (`bond_quotes.json` `price_rub`); без него — «Цена 50,84 % ном.».

## Главная v6 (ветка `feature/home-covers-hero-video`)
- **Герой — слайдшоу.** Окно `.win` (~540 px, `max-width: 540px`, пропорции 16:10, как MacBook) листает шесть экранов-мокапов по порядку: Блог, Симулятор, Бэктест, Скринеры, Мой портфель, Учёт расходов (`JOURNEY` и `SCREENS` в `home-screens.js`; те же мокапы, что были в блоке шагов: фото обложек в «Блоге», красная метка просадки на бэктесте и т. д.; значения — из data-файлов, UI не считает). Шапка окна: три точки macOS слева (красная/жёлтая/зелёная), адресная строка `finserv/<раздел>` (`#hero-url`), бейдж «пример», шесть сегментов `#hero-seg button` (метка экрана; активный заполняется за время показа, `aria-current`, `aria-label` «N. Название»), кнопка паузы `#hero-toggle` (aria-pressed). Плиток-обзора и курсора (`.ov*`) нет.
- **Вёрстка экранов.** Экраны верстаются в ширине 580 px внутри `#hero-fit` (панели стопкой в одной ячейке grid, высота = высота окна) и `page-home.js` (`ResizeObserver`) масштабирует `#hero-fit` под ширину `#hero-scr` (`transform: scale`): при окне 540 px масштаб ≈ 0,93, шрифт экранов ≥ 11,5 px → ≥ 10,7 px на странице. Содержимое всех шести экранов кончается у низа (последний блок тянется, внутренний отступ 8 px), ничего не обрезано. На герое для экранов сокращены: скринер — без колонки «Волатильность» и 4 строки, журнал — 5 операций, симулятор — 2 строки сценариев (в DOM остаются). Медиа-запросов по ширине экрана внутри `#hero-fit` нет: раскладка не зависит от окна браузера; на телефоне окно просто уменьшается.
- **Автосмена** — общий `cycle.js`: root `#home-hero`, `data-interval="5500"` (мс), смена кроссфейдом со сдвигом на 18 px, пауза по hover/клавиатурному фокусу и кнопкой, остановка после ручного выбора метки, стоит, пока герой вне экрана (IntersectionObserver) и на скрытой вкладке; при `prefers-reduced-motion` — статично первый экран, без автосмены и без анимации прогресса. `aria-live` нет; у окна `aria-label`, у каждого экрана `sr-only`-описание и `aria-label`, неактивные экраны `aria-hidden`.
- **Телефон** (≥ 1280 px): 128×224 px, лента карточек (Бэктест, Скринеры) и нижняя навигация; всё внутри экрана телефона в его границах (без обрезки и горизонтального переполнения), на окно заходит на 12 px (только внешнее поле), верх ≈ 38 % высоты окна, низ на 16 px ниже окна; на < 1280 скрыт. Колонки героя `.85fr / 1fr`.
- **«От идеи до портфеля — в одном месте»** (`#home-journey`): шесть равных плиток-обложек `#home-covers a.cv` (3 в ряд на ≥ 1100 px, 2×3 на планшете, 1 колонка ≤ 640 px) в порядке шагов: Блог `#/blog` (`nx-learn`), Симулятор `#/simulator` (`nx-simulator`), Бэктест `#/tools/backtest` (`nx-portfolios`), Скринеры `#/screener/stocks` (`nx-screeners`), Мой портфель `#/my` (`nx-my`), Учёт расходов `#/budget` (`nx-budget`, «Скоро»). Обложка 16:10 (`srcset` 800w/1400w), заголовок со стрелкой ↗, описание `.cv-d` (тексты шагов, без цифр). Статичная разметка в `index.html`. `@media (hover: hover)`: описание невидимо и выезжает поверх низа обложки на тёмном градиенте при hover и клавиатурном фокусе (`:focus-visible`, фокус-кольцо 3 px); на `hover: none` описание всегда видно под заголовком. `prefers-reduced-motion` — без переходов и масштабирования.
- **Удалено:** журнал шагов (`#home-steps`, `#jr-*`, `.jgrid/.lm/.lr/.dk/.jwin`, автосмена `#jr-toggle`, `buildJourney`), блок «Куда дальше» (`#home-next`, `.nx*`, тесты), плитки-обзор героя и курсор (`TILES`, `overview`, `.ov*`).
- Затемнение героя — без изменений (см. v5).

## Блог (`web/js/page-blog.js`, `web/css/blog.css`)
- Маршруты: `#/blog` (каталог), `#/blog?topic=<id>` (фильтр темы — в адресе, `history.replaceState`; неизвестная тема = «Все»), `#/blog/<slug>` (статья; неизвестный slug — «Статья не найдена» со ссылкой «Все материалы блога»), `#/learn` → редирект на `#/blog`. Пункт меню «Блог» (`data-nav="blog"`, подсвечен и на статье) после «Мой портфель», ссылка в подвале. `document.title`: «Блог — FinServ» / «<заголовок> — FinServ». Фокус на h1 при переходе (заготовка h1 рисуется сразу, данные доезжают позже).
- Данные: `public/data/blog.json` (api): `{updated, source, topics[{id,label}], posts[{slug, title, topic, topic_label, description, date_label, featured, cover{file}, lead, figures[{label,value}], body_html, sources[{title,url|null}], read_min}]}`. Используется `cover.file` (кадр 1,7:1, `object-fit: cover`; спрайты не нужны). Пустой `date_label` — без разделителя; `read_min` не показывается; источник без url — текстом.
- Каталог: чипы тем, крупная featured-карточка (только на «Все») и сетка 3/2/1 колонки; карточки одной высоты (заголовок и описание — по 3 строки, line-clamp), обложки `width/height` + `aspect-ratio`, первая — eager, остальные lazy, `alt` = заголовок.
- Статья: колонка ≤760 px, Montserrat; мета, h1, лид, блок `figures`, обложка, тело, «Первичные источники», соседние статьи (`nav`). Заголовки/мета/описания — только `textContent`. `body_html` вставляется один раз через `<template>` и `sanitize()`: убираются script/style/iframe/object/embed/link/meta/base/form, on*-атрибуты, `style`, `srcdoc`, ссылки `javascript:`/`vbscript:`/`data:`; внешним ссылкам `rel="noopener noreferrer" target="_blank"`; таблицы — в скролл-контейнере `.table-scroll`.
- Тесты: `tests/test_web_blog.py`, блоки v5 в `tests/test_web_home.py`.

## Вклады `/screener/deposits` (ветка `feature/dmitrij-vklady`)

Витрина банковских вкладов: данные трёх агрегаторов (Сравни, Банки.ру, Финуслуги — с разрешения владельцев,
некоммерческое использование, ссылка на источник обязательна) собирает сборщик раз в сутки; браузер только
фильтрует, сортирует и считает эффективную ставку и доход по формулам ниже.

### Данные: `public/data/deposits.json` (api, сборщик `--only deposits`)

Файл хранится в **компактном формате** (минифицированный JSON, ~350 КБ вместо ~1,8 МБ; раздача без gzip):

```
{ format: 2, updated, region,
  sources: [ {id, name, url, ok, count, updated, error} ],     // как ниже; url задаёт хост ссылок источника
  banks:   [ {name, inn, logo} ],                              // logo — путь относительно web/ или null
  strings: [ "Лучший %", "Для новых клиентов", "/products/deposits/deposit/25413/", … ],   // словарь строк
  fields:  ["id","bank","name","term_days","rate","rate_min","amount_min","amount_max","capitalization",
            "payout","replenish","withdraw","early_close","online","new_clients_only","conditions","sources",
            "rate_mismatch","via"],    // via добавлен позже: в файле без него via = null
  rows:    [ [null, 3, 17, 181, 0.165, null, 10000, null, "none", "end", 0, 0, "reduced", 1, null, [5], [[1, 42, 0.165]], 0, null] ] }
```

* `id` — `null`, если совпадает с `slug(bank)-slug(name)-term_days` (иначе строка, напр. с суффиксом `-2`);
  `bank` — индекс в `banks`; `name` и `conditions[]` — индексы в `strings`; булевы — `1`/`0`/`null`.
* `sources[]` строки — `[индекс источника в sources, индекс URL в strings, ставка, пометка?]`; URL — путь от хоста
  `url` источника (полный URL, если хост другой); пометка — `"effective"` (= `rate_kind: "effective"`) или
  капитализация источника (= поле `capitalization`).
* Разворачивают без потерь `unpackDeposits` (`web/lib/deposits.js`, вызывается в `loadDeposits`) и
  `unpack_deposits` (`core/analytics/deposits.py`; упаковка — `pack_deposits`). Старый формат (с `data`) оба
  принимают как есть. Ниже — развёрнутые объекты, которые получает страница.

**Логотипы банков** не грузятся у посетителя с CDN агрегаторов: сборщик скачивает их один раз в
`web/img/banks/<slug банка>.<svg|png|jpg|webp>` (`core/data/bank_logos.py`; только https, проверка Content-Type и
сигнатуры, ≤ 100 КБ, SVG санитизируется — без script/foreignObject/on*/внешних ссылок; перекачка раз в 30 дней или
при смене исходного URL, справочник загрузок — `public/data/bank_logos.json`; сбой — прежний файл или `null`).
`bank_logo` — путь относительно `web/` (`img/banks/sberbank.svg`), как `img/uk/…` у логотипов УК: страница
`web/index.html` подставляет его в `<img src>` как есть.

Развёрнутый вид:

```
{ updated: "2026-11-30T06:00:00+03:00",
  region: "Москва",
  sources: [ {id: "sravni"|"banki"|"finuslugi", name: "Сравни", url: "https://www.sravni.ru/vklady/",
              ok: true, count: 412, updated: "...", error: null} ],
  data: [ {
    id: "sber-luchshiy-181",          // стабильный: slug(банк)-slug(вклад)-term_days
    bank: "Сбербанк", bank_inn: "7707083893" | null, bank_logo: "img/banks/sberbank.svg" | null,
    name: "Лучший %",
    term_days: 181,                   // срок, дни (целое)
    rate: 0.165,                      // НОМИНАЛЬНАЯ годовая ставка, доля (максимум по сумме для этого срока) —
                                      // у источника с наивысшим приоритетом Банки.ру → Финуслуги → Сравни
    rate_min: 0.15 | null,            // минимальная по сумме (если у источника есть сетка)
    amount_min: 10000 | null, amount_max: 30000000 | null,   // ₽
    capitalization: "none"|"daily"|"monthly"|"quarterly"|"semiannual"|"annual",
    payout: "end"|"monthly"|"quarterly"|"semiannual"|"annual"|null,  // выплата процентов (если не капитализация)
    replenish: true|false|null, withdraw: true|false|null,   // пополнение / частичное снятие
    early_close: "rate_kept"|"reduced"|null,                  // досрочное закрытие
    online: true|false|null, new_clients_only: true|false|null,
    conditions: ["Для новых клиентов", "При подписке"],       // прочие условия текстом
    sources: [ {id: "sravni", url: "https://…/vklad/…", rate: 0.165,     // где найден; rate — как у источника
                rate_kind: "effective"} ],    // "nominal"|"effective"; нет поля — номинальная. "effective" —
                                              // у Сравни для вкладов с капитализацией (номинальной ставки у неё нет):
                                              // такая ставка не входит в rate и rate_mismatch
                // capitalization: "monthly"… — необязательно: номинальная ставка источника при ЕГО капитализации,
                // отличной от capitalization строки; в rate/rate_min не входит, но при отличии от rate > 0,1 п.п.
                // rate_mismatch = true
    rate_mismatch: false               // true, если ставки источников по этому вкладу расходятся > 0.1 п.п.,
    via: "finuslugi" | null            // "finuslugi" — вклад через платформу Финуслуг (см. ниже), иначе null
  } ] }
```

* Объединение дублей: банк (по лицензии, ИНН или нормализованному названию), нормализованное название вклада
  и срок, отличающийся не больше чем на 3 дня (или попадающий в диапазон срока строки Банки.ру); `term_days` —
  по приоритету источников (Банки.ру, Финуслуги, Сравни). `capitalization` — по тому же приоритету; `rate` —
  номинальная ставка источника с наивысшим приоритетом Банки.ру → Финуслуги → Сравни среди записей с той же
  капитализацией (`rate_min`, `amount_min`, `amount_max` — той же записи; прочие условия — сначала из записей с этой
  капитализацией); ставка Сравни без капитализации при итоговой капитализации ≠ none — `rate_kind: "effective"`,
  в `rate` не входит; все источники — в `sources[]`. `rate_mismatch` — если любая номинальная ставка источника отличается от `rate` больше 0,1 п.п. Номинальная ставка Банки.ру/Финуслуг при другой
  капитализации — в `sources[]` с полем `capitalization` (своя капитализация источника), в `rate` не входит;
  если она отличается от `rate` больше 0,1 п.п. — тоже `rate_mismatch: true`.
* Финуслуги (вклады платформы, свои условия) в склейку соседних сроков не входят: запись Финуслуг прикрепляется к
  ближайшей прямой строке других площадок (тот же банк и название, срок ±3 дня / диапазон Банки.ру) и склеивается с
  ней, только если её номинальная ставка — при той же капитализации и отличается от ставки прямой строки не больше
  0,1 п.п. Тогда `via: null`, а Финуслуги — только ссылка в `sources[]`: `rate` (приоритет — среди прямых источников,
  Банки.ру → Сравни), суммы, `rate_min`, условия и `rate_mismatch` строки — от прямых источников. Иначе — отдельная строка `via: "finuslugi"`, `id` = `slug(банк)-slug(вклад)-срок-finuslugi`,
  `sources[]` — только Финуслуги (в прямой строке Финуслуг нет). Если Финуслуги — единственный источник вклада,
  тоже `via: "finuslugi"`, `id` без суффикса.
* Только рублёвые вклады. Регион — Москва (у источников, где ставка зависит от региона).
* Если источник упал — его записи берутся из прошлого `deposits.json` (`ok: false`, `error` — кратко, `updated` —
  прежний), остальные обновляются; в `rate` восстанавливаются только ставки без `rate_kind: "effective"`. Если
  прошлым данным источника больше 14 дней — они не переносятся (источник выпадает из витрины до восстановления). Ноль записей у всех источников — сборщик не перезаписывает файл (как `_check`).

### Расчёт: `core/analytics/deposits.py` (Python, api) ≡ `web/lib/deposits.js` (JS, api)

Обозначения: r — номинальная ставка (доля), T = term_days / 365, m — капитализаций в год
(daily 365, monthly 12, quarterly 4, semiannual 2, annual 1; none → без капитализации).

* Множитель за срок G: с капитализацией `(1 + r/m)^(m·T)`; без капитализации `1 + r·T`.
* Эффективная ставка «за срок, в пересчёте на год» (как у банков): `eff_simple = (G − 1) / T`.
* Эффективная ставка «сложная годовая» (APY): `eff_apy = G^(1/T) − 1`.
* Доход на сумму S: `S·(G − 1)`, итог `S·G`. Налог не учитывается (отмечено в методике).
* Дробное число периодов капитализации (`m·T` не целое) — по формуле со степенью, без округления.

| Python (`core/analytics/deposits.py`) | JS (`web/lib/deposits.js`) | Что делает |
|---|---|---|
| `CAP_PER_YEAR: dict` | `CAP_PER_YEAR` | {"daily":365,…,"none":0} |
| `growth_factor(rate, term_days, capitalization) -> float` | `growthFactor(rate, termDays, cap)` | G |
| `effective_rate_simple(rate, term_days, capitalization) -> float` | `effectiveRateSimple(…)` | eff_simple |
| `effective_rate_apy(rate, term_days, capitalization) -> float` | `effectiveRateApy(…)` | eff_apy |
| `deposit_income(amount, rate, term_days, capitalization) -> float` | `depositIncome(…)` | S·(G−1) |
| — | `loadDeposits(base = DEFAULT_DATA_BASE) -> {updated, region, sources, data}` | загрузка, к каждой записи добавляет `eff_simple`, `eff_apy` |
| — | `filterDeposits(rows, f) -> rows` | f: `{amount, termMin, termMax, rateMin, capitalization:[…], payout:[…], replenish, withdraw, online, hideNewClientsOnly, banks:[…], sources:[…], q}`; `amount` отсекает по amount_min/amount_max; null-поля при фильтре «да» не проходят |
| — | `TERM_BUCKETS` | [{key:"1m",label:"до 1 мес.",min:1,max:45}, 3m 46–135, 6m 136–270, 1y 271–450, 2y 451–900, 3y+ 901+] |
| — | `COLUMNS_DEPOSITS` | колонки для таблицы (key, label, type: text/pct/rub/days/bool, group) |

Сортировка — общей `sortRows` из `web/lib/screener.js`.

### Интерфейс (site): вкладка «Вклады» в `screenerTabs`, маршрут `#/screener/deposits`

* Сверху: сумма вклада (по умолчанию 500 000 ₽), срок (кнопки TERM_BUCKETS + «любой»), мин. ставка,
  условия-переключатели (капитализация, пополнение, снятие, онлайн, скрыть «для новых клиентов»), банк, источник, поиск.
* Ключевые цифры: лучшая ставка по выбранному сроку, медиана, число вкладов и банков, ключевая ставка ЦБ (`key_rate.json`) для сравнения.
* Таблица: банк (логотип), вклад, срок, ставка, эфф. за срок, эфф. APY, капитализация, выплата, пополнение/снятие,
  мин. сумма, доход и итог на введённую сумму, источники (ссылки). Сортировка, пагинация, CSV, выбор колонок, состояние — в query.
* Интерактив: диаграмма «срок — ставка» (точки = вклады, наведение → банк и вклад, клик → строка); лучшая ставка по каждому сроку.
* Плашка: «Данные: Сравни, Банки.ру, Финуслуги (ссылки), обновлено …; ставки — справочно, уточняйте в банке; не является рекомендацией».
  Если у источника `ok: false` — пометка «не обновился, данные на …».
* Методика (`web/index.html`, вкладка «Методика», и `tab-method.js` при необходимости): обе формулы эффективной ставки с пояснением.
* Демо-режим `?demo=1`: если `deposits.json` нет — небольшой встроенный набор из `web/lib/deposits.js` (`DEMO_DEPOSITS`).

## Мой портфель v2: аналитика, сводный вид, нерыночные активы, примеры (ветка `feature/dmitrij-moy-portfel`)

Ориентир по набору функций — аналитика портфеля cfpro.ru (демо `portfolio.html?demo=1`): повторяем **функции и
структуру разделов**, а не дизайн, тексты и названия — их делаем свои, в стиле FinServ (токены `web/css/tokens.css`).
Данные пользователя по-прежнему только в его браузере (localStorage), расчёты — `web/lib`, интерфейс только вызывает.

**Владение в этой задаче:** `api` — `web/lib/portfolio-analytics.js` (новый), `web/lib/ledger.js`, `web/js/portfolio-store.js`
(схема данных и миграция; исключение из таблицы владельцев на эту задачу), Python-зеркало `core/portfolio/ledger.py` —
только если меняются формулы, общие с ним. `site` — `web/js/page-myportfolio.js` (+ новые модули страницы `web/js/my-*.js`
по желанию), `web/index.html`, `web/css/*`. `site` не правит `portfolio-store.js` и `web/lib`.

### Данные: `finserv.portfolio.v2` (portfolio-store.js, api)

```
{ version: 2, nextId,
  portfolios:  [{id, name, kind: "broker"|"iis"|"deposit"|"npf"|"alt"|"other", created, benchmark, target, rebalance, band,
                 last_rebalance, goals: {income_month: number|null, return_year: number|null}}],
  assets:      [{id, portfolio_id, name, class: "deposit"|"npf"|"real_estate"|"business"|"loan"|"precious"|"collectible"|"crypto"|"other",
                 note}],                                   // нерыночные активы, оценка — вручную
  valuations:  [{id, asset_id, date, value}],             // ручные оценки стоимости на даты, ₽
  transactions:[{id, portfolio_id, date, type, secid|null, asset_id|null, qty, price, amount, fee, note}] }
```
* Типы операций: BUY, SELL, DIVIDEND, COUPON, INCOME (прочий доход: проценты вклада, аренда, выплаты по займу),
  DEPOSIT, WITHDRAW, FEE, TAX. У рыночных операций `secid`, у нерыночных — `asset_id` (одно из двух; DEPOSIT/WITHDRAW/FEE/TAX — без обоих или с любым).
* Нерыночный актив: BUY — вложение `amount` (qty не нужен), SELL — изъятие `amount` (уменьшает вложенное пропорционально
  доле изъятой стоимости `amount / оценка на дату`, остаток — реализованный результат), INCOME/DIVIDEND/COUPON — доход.
  Стоимость на дату = последняя ручная оценка не позже даты; до первой оценки — вложенное нетто. Без оценок — вложенное нетто
  с пометкой «нет оценки».
* Миграция v1 → v2 при чтении (kind "broker", goals null, assets/valuations пустые); экспорт/импорт JSON — v2, импорт v1 поддерживается.
* Методы store (в дополнение к текущим): `createPortfolio(name, {kind, benchmark})`, `updatePortfolio` (+kind, goals),
  `assets(pid?)`, `addAsset(pid, {name, class, note})`, `updateAsset`, `deleteAsset` (удаляет его оценки и операции),
  `valuations(assetId)`, `addValuation(assetId, {date, value})`, `deleteValuation(id)`, `state()` — копия всего состояния
  (для аналитики), `loadExample()` / `exampleState()` — см. «Примеры».

### Расчёт: `web/lib/portfolio-analytics.js` (api, чистые функции, без DOM и сети, кроме явных загрузчиков)

Все функции принимают `book = makeBook(state, selectedIds)` — объединение выбранных портфелей (операции с ключами
`secid` или `asset:<id>`, портфели, активы, оценки). `selectedIds = null` — все портфели.

| Функция | Возвращает |
|---|---|
| `makeBook(state, selectedIds)` | `{portfolios, assets, valuations, tx, keys}` |
| `loadMarket(book, {base, fetchImpl, today})` | async: `{quotes: {SECID: {price, prev, name, kind, board, faceValue, currency}}, prices: Frame, bench: {IMOEX, MCFTR,…}, coupons: {SECID: [...]}, dividends: {SECID: [...]}, meta: {SECID: {class, sector, issuer, rating?}}}` — через существующие `quotes.js`, `symbol.js`, `data.js`, файлы `dividends.json`, `tinvest_shares.json`, `screener_bonds.json`; ошибки по отдельным бумагам не роняют расчёт (поле `warnings`) |
| `holdings(book, market, today)` | строки активов: `{key, secid, assetId, name, class, qty, price, avgCost, dayChange, dayChangePct, value, share, invested, unrealized, unrealizedPct, totalPnl, totalPnlPct (с доходами и закрытыми сделками), income12m, incomeYield, noValuation}` + строка «Деньги» (`key: "cash"`) |
| `overview(book, market, today)` | `{value, dayChange, dayChangePct, profit, profitPct, xirr, passive12m, passiveMonthAvg, passiveYield, goals: {income: {target, actual, share}, return: {target, actual, share}}, counts: {assets, issuers, portfolios}, warnings}` |
| `dynamics(book, market, {period: "1M"|"3M"|"6M"|"YTD"|"1Y"|"3Y"|"ALL", benchmark, mode: "return"|"result"|"capital"})` | `{dates, portfolio[], benchmark[], periodReturn, benchReturn, gapPp, resultRub, periods: {1M:…, …}}` — доходность — TWR (без влияния пополнений), «результат» — накопленная прибыль ₽, «капитал» — стоимость и внесено нетто |
| `monthlyReturns(book, market)` | `{years: [{year, months: [12 × доля|null], total, goal}], ytd}` — месяц — TWR месяца, год — произведение месяцев; goal — цель по доходности за год (или пропорционально для неполного года) |
| `profitBreakdown(book, market)` | `{total, revaluation, income, realized, feesTaxes, byAsset: [{key, name, total, pct}] (по убыванию |total|)}` |
| `incomeForecast(book, market, today, months = 12)` | `{total, monthAvg, yield, byMonth: [{month: "YYYY-MM", amount, coupons, dividends, funds, other}], byType, bySource: [{key, name, months[], total}], received12m, upcoming: [{date, key, name, type, amount, status: "declared"|"forecast"}], events: [{date, key, name, type: "last_buy"|"record"|"payment"|"coupon"|"maturity"|"offer"}]}` — купоны и погашения: bondization (будущие даты, сумма × qty); дивиденды: объявленные из dividends.json (status declared), иначе прогноз по выплатам за последние 12 мес. (forecast); фонды с выплатами — по истории DIVIDEND за 12 мес.; нерыночные — по истории INCOME за 12 мес. (forecast). До налога. |
| `structure(book, market)` | `{classes: [{class, label, value, share, count}], sectors: [...], issuers: [...], concentration: {top1: {name, share}, top5share, hhi}, incomeBearingShare, idleCashShare}`; классы: Акции, Облигации, Фонды, Деньги, Вклады, НПФ, Недвижимость, Бизнес, Займы, Драгметаллы, Коллекции, Криптовалюта, Другое |
| `transactionsView(book, {types, period: "all"|"YYYY"|"YYYY-MM", keys})` | `{rows (по убыванию даты, с name и portfolio), totals: {bought, sold, income, principal, deposits, withdrawals, fees, taxes}, counts: {buy, sell, income, other}, periods: [...доступные годы и месяцы]}` |
| `feesTaxes(book)` | `{byYear: [{year, tradeFees, fees, taxes, total}], byPortfolio: [...], byMonth: [...]}` — из операций (комиссии сделок, FEE, TAX); расчёта НДФЛ и вычетов нет (отдельная задача) |
| `EXAMPLE_STATE` | состояние v2 с тремя выдуманными портфелями (см. «Примеры») |

Числа — доли (0.083 = 8,3 %), суммы — ₽. Формулы TWR/XIRR — существующие (`ledger.valueHistory`, `engine.backtest.xirr` /
их порт в lib); новых формул коэффициентов нет — инвариант 2 не затрагивается.

### Примеры (`EXAMPLE_STATE`, api; режим — site)

Три выдуманных портфеля на настоящих котировках Мосбиржи, операции с 2024 г.: «Брокерский счёт» (акции, ОФЗ, корпоративные
облигации, БПИФ, деньги), «ИИС» (облигации и фонды, пополнения раз в квартал), «Пенсия и подушка» (kind npf/deposit/alt:
счёт НПФ с ежегодными оценками, банковский вклад с оценками и выплатами процентов, доля в квартире под сдачу с арендой INCOME).
Цели: 100 000 ₽/мес пассивного дохода, 15 % годовых. Режим `#/my?example=1`: плашка «Это пример — счета и цифры выдуманные»,
данные пользователя не трогаются и не сохраняются, кнопка «Скопировать пример себе» (store.loadExample — добавляет портфели
к своим, переименовывая при совпадении названий) и «Выйти из примера». Кнопка «Посмотреть пример» — на пустой странице и в шапке.

### Интерфейс `#/my` (site)

* Шапка: заголовок, число активов и эмитентов, дата расчёта; **выбор портфелей**: «Все портфели» или любой набор
  (меню с галочками, у каждого — тип), выбор в query (`?p=1,3`) и localStorage.
* Вкладки: **Обзор · Активы · Пассивный доход · Доходность · Структура · Операции · Налоги и комиссии · Управление**
  (вкладка в query `?tab=`).
  * Обзор: карточки стоимость (за день), прибыль (за всё время, %), XIRR, пассивный доход (годовых, ₽/мес), кольца целей;
    график динамики (переключатель доходность/результат/капитал, периоды 1М…Всё, против бенчмарка, «отстаёте/опережаете на N п.п.»);
    доходность по месяцам (полоса 12 месяцев); структура по классам (кольцо); ближайшие события и выплаты; крупнейшие позиции;
    рост и падение за день; «из чего сложилась прибыль»; кто дал прибыль (топ-3 / анти-топ-3).
  * Активы: итоги, фильтр по классам, таблица `holdings` (выбор колонок, сортировка, CSV), отклонение от целевых долей → ссылка на «Ребалансировки».
  * Пассивный доход: итоги и цель, столбики по месяцам (стек купоны/дивиденды/фонды/прочее, линия цели), таблица «источник × месяц», ближайшие выплаты и события.
  * Доходность: сетка «год × месяц» (`monthlyReturns`) с целью, «кто дал прибыль» (столбики `profitBreakdown.byAsset`),
    разложение прибыли; показатели эффективности и сравнение со стратегиями (перенос из текущих вкладок).
  * Структура: классы, отрасли, эмитенты, концентрация, доля приносящих доход и «деньги без работы».
  * Операции: фильтры по типу, периоду, активу; итоги периода; таблица (удаление операций — только у своих портфелей).
  * Налоги и комиссии: по годам и портфелям, пометка «расчёт НДФЛ и вычетов — скоро».
  * Управление: портфели (создать с типом, переименовать, цели, удалить), операции (форма с выбором рыночная бумага /
    нерыночный актив; для нерыночных — «внести из внешних средств» добавляет парную DEPOSIT), нерыночные активы и их оценки
    (добавить/изменить/удалить, история оценок), импорт/экспорт CSV/JSON (как сейчас).
* Все суммы — ₽, проценты с запятой; пустые состояния с подсказкой; адаптив; доступность (aria, подписи графиков).
* Дисклеймер: «Расчёт справочный, не является индивидуальной инвестиционной рекомендацией».

### Уточнения реализации (api)

* **Хранилище.** Ключ `finserv.portfolio.v2`; если его нет — читается `finserv.portfolio.v1` и мигрирует в памяти, первая
  запись идёт в v2, ключ v1 не удаляется и не перезаписывается. В ключе v1 данные не версии 1 → чистый старт с предупреждением
  (`store.warning()`), исходная строка уходит в `finserv.portfolio.v2.bak` перед первой записью. Один счётчик `nextId` на
  портфели, активы, оценки и операции. Экспорт `normalize`, `STORE_KEY`, `LEGACY_KEY`, `KINDS` (тип портфеля → подпись),
  `ASSET_CLASSES` (класс актива → подпись). Новые методы сверх списка: `asset(id)`, `exportCsv(pid)`.
  `createPortfolio(name, {kind, benchmark, goals})`; `updatePortfolio(id, {goals: {income_month?}})` — цели сливаются
  с текущими (частичное обновление). `addValuation` на ту же дату заменяет оценку, возвращает её id. `addTx` для нерыночного
  актива — `{date, type, asset_id, amount, fee, note}` (qty/price не нужны); актив должен принадлежать портфелю.
  `loadExample()` → массив id новых портфелей; совпавшее название получает суффикс « (пример)», « (пример 2)»…;
  `exampleState()` — копия, в localStorage ничего не пишется. `importJson(..., "merge")`: одноимённые портфели и активы
  (в них) сливаются, оценка на уже занятую дату не перезаписывает свою.
* **CSV.** Столбцы прежние + необязательные `asset` (название нерыночного актива этого портфеля, без учёта регистра; `secid`
  при этом пустой) и `asset_class` (класс, если актива ещё нет — он создаётся; по умолчанию `other`). Выгрузка `exportCsv`
  добавляет столбец `asset` в конец заголовка, только если в портфеле есть операции с нерыночными активами. Импорт атомарный
  (ошибка — не добавляется ни операций, ни активов). Тикер и актив одновременно — ошибка.
* **ledger.js.** Тип `INCOME` («Доход», знак +, доход позиции); то же в `core/portfolio/ledger.py` (TX_TYPES, cash_flow,
  positions). Новое: `keyOf(tx)`, `assetValues(tx, valuations, dates)`, необязательный `{valuations}` у `positions`,
  `valuation`, `valueHistory`. Стоимость нерыночного актива — последняя оценка не позже даты (оценка = конец дня, после операций
  этого дня), **скорректированная на вложения (+amount) и изъятия (−amount) после неё**; до первой оценки — вложенное нетто.
  SELL: доля = amount / стоимость перед изъятием (≤ 1), вложенное × доля списывается, реализованный = amount − fee −
  списанное. Для рыночных бумаг поведение прежнее (паритет с Python).
* **loadMarket** отдаёт также `splits: {SECID: [{date, before, after}]}` (`market.splits`, дробления по сегодняшнюю дату; применяются через `ledger.applySplits`).
* **loadMarket** дополнительно отдаёт `today`, `start`, `bonds: {SECID: {amortizations, offers, matDate, offerDate}}`;
  `coupons[SECID]` — `[{date, value, rate}]` (bondization); `quotes[SECID]` ещё `change` (₽ за бумагу с прошлого закрытия,
  в неторговый день 0; у облигаций — по чистой цене), `changePct`, `market`, `lot`; `meta` — `{class, sector, issuer, name, isin,
  board, ofz?, fundClass?, manager?}`, рейтинга нет. `warnings: [{key: SECID|null, message}]` — только по бумагам, которые
  сейчас в портфеле. `prices` — **полная цена**: облигации — цена% × номинал на дату / 100 + НКД на дату (решение пользователя), см. ниже.
* **Полная цена облигаций в истории** (только «Мой портфель»): `quotes.priceHistoryRubFull(secids, start, end, {fetchImpl, coupons})`
  — для облигаций история торгов ISS `/history/engines/stock/markets/bonds/securities/{id}` (колонки TRADEDATE, BOARDID, CLOSE,
  LEGALCLOSEPRICE, ACCINT, FACEVALUE, FACEUNIT, CURRENCYID; строки основного режима, есть и в дни без сделок): цена = CLOSE, без сделок —
  LEGALCLOSEPRICE, иначе последняя; номинал — на дату (учитывает амортизацию); стоимость = цена% × номинал / 100 × курс(валюта номинала)
  + ACCINT × курс(валюта расчётов). На дату купона без строки истории добавляется точка с НКД = 0 (ffill не переносит старый НКД через
  выплату). Свечи облигаций при этом не запрашиваются (история — страницы по 100 строк против 500 у свечей: ≈ 8 запросов на облигацию
  за 3 года вместо 2; в свечах ACCINT нет). Прочие бумаги — как `priceHistoryRub`. `priceHistoryRub` и бэктест, сравнение, страница
  бумаги не изменены. Текущая котировка облигации: ACCRUEDINT ISS считается на дату расчётов T+1 и накануне купона уже 0, поэтому
  если купон приходится на следующий рабочий день, его сумма добавляется к цене (`quotes[SECID].couponDue`) — держатель на сегодня
  его получит; так `overview.value` совпадает с последней точкой `dynamics` с точностью до внутридневного движения.
* **Недостающие пополнения (долг).** Если у портфеля на конец дня денег < 0, на этот день добавляется синтетическое
  пополнение на недостачу. Следующие настоящие DEPOSIT сначала гасят этот долг (FIFO): погашенная часть из них в расчёте убирается,
  поэтому внешний поток учитывается один раз — в день недостачи (для XIRR, TWR и «внесено нетто»). Пример: BUY 100 000 13.01,
  DEPOSIT 100 000 14.01 → стоимость 100 000, деньги 0, внесено 100 000. Предупреждения (`overview.warnings`, поле `level`):
  долг остался — `level: "warn"` «…недостающие N ₽ считаются внесёнными…»; всё погашено позже — `level: "info"` «…пополнения
  внесены позже покупок — для расчёта они отнесены к дате покупки». Операции пользователя не меняются.
* **Актив только с оценками.** Если у нерыночного актива есть оценки, но нет ни одной BUY не позже первой оценки, расчёт
  считает, что на дату первой оценки вложена её сумма (синтетическая BUY; деньги на неё — свободный остаток портфеля, иначе
  синтетическое пополнение по правилу долга выше; в операции пользователя ничего не пишется). Предупреждение — `level: "warn"`. Доход и прибыль по активу — от первой оценки. Предупреждение в `overview.warnings`: `{key: "asset:<id>", message:
  "«<название>»: нет операций вложения — считаем, что на <ДД.ММ.ГГГГ> вложено <сумма> ₽ (первая оценка). Добавьте вложения,
  чтобы прибыль и доходность считались точнее."}`.
* **normalize (store):** даты операций и оценок — существующие календарные даты (`2024-02-30` — ошибка); две оценки одного
  актива на одну дату в файле — остаётся последняя по порядку (как `addValuation`: одна оценка на дату), без ошибки.
* **Мягкая миграция v1** (`migrateV1(raw) -> {state, skipped}`): битые портфели и операции ключа v1 пропускаются (операции
  пропущенного портфеля — тоже), остальное переносится; список — в `store.warning()`. Импорт JSON по-прежнему строгий.
* **Резервные копии:** `finserv.portfolio.v2.bak` — последняя, `.bak.1`, `.bak.2` — предыдущие (всего 3), время записи —
  `finserv.portfolio.v2.bak.meta` (JSON-массив ISO-меток, новые первыми). Пишутся перед заменой (importJson replace) и
  перед первой записью поверх нечитаемых данных.
* **`store.addTxBatch(txs)`** — `txs: [{portfolio_id, …операция}]`, атомарно (ошибка в любой → ничего не добавлено,
  UserError «Операция N: …»), → массив id. Для парных операций (DEPOSIT + BUY нерыночного актива).
* **`holdingsTotals(rows)`** (rows — результат `holdings`) → `{value, invested, unrealized, totalPnl, dayChange, income12m,
  noPriceCount}`; `value` — со строкой «Деньги» и совпадает с `overview.value`; остальное — без денег, позиции без цены не входят.
  `holdings` по-прежнему возвращает массив. `feesTaxes(book).total` — `{tradeFees, fees, taxes, total}`.
* **`dynamics.periods[P]`** — `null`, если период длиннее истории (начало периода раньше первой даты). Исключения: `ALL` и `YTD`
  при истории с начала текущего года (тогда YTD — с первой даты). Основной ряд и `periodReturn` для запрошенного `period` при этом
  считаются с начала истории.
* **`monthlyReturns.years[].monthsMerged[12]`** — `true`, если у месяца перед ним были месяцы без данных и доходность месяца
  охватывает и их (от последнего известного конца месяца).
* **Эмитент корпоративной облигации** — из полного названия выпуска ISS (`NAME` без хвоста с номером серии, например
  «Мобильные ТелеСистемы 002P-02» → «Мобильные ТелеСистемы»), без дополнительных запросов.
* **Цели набора портфелей:** доход — сумма `income_month` выбранных портфелей; доходность — средняя `return_year`,
  взвешенная по стоимости портфелей. `goals.income.actual` — пассивный доход за 12 мес. / 12, `goals.return.actual` — XIRR.
* **holdings** — только открытые позиции (`{includeClosed: true}` — и закрытые), по убыванию стоимости, «Деньги» последней.
  Доп. поля: `portfolioId` (нерыночные), `sector`, `issuer`, `realized`, `income`, `noPrice`, `open`, `bought`.
  `totalPnlPct` — к сумме всех покупок по позиции.
* **dynamics** — доп. поля `invested[]` (внесено нетто нарастающим итогом), `benchmarkKey`, `mode`, `period`; `periods[P] =
  {ret, bench, gap, result}`; `gapPp` — доля (0.023 = 2,3 п.п.). Бенчмарк в режимах result/capital — те же пополнения, вложенные в индекс.
* **incomeForecast** — месяцы с месяца `today`, события строго после `today`. Тип выплаты в `upcoming`: `coupon | dividend |
  fund | other | principal`; `byMonth[]` и `byType` содержат ещё `principal` (возврат номинала, не входит в `amount`/`total`);
  в `events` — ещё `principal` (частичная амортизация); `maturity` — последняя выплата номинала.
* **structure** — `sectors` только по биржевым бумагам (доли от их суммы), `issuers` и `concentration` — от всей стоимости
  (деньги не эмитент). Элементы `sectors`/`issuers`: `{name, value, share, count}`.
* **transactionsView(book, {types, period, keys, market})** — `market` необязателен (названия бумаг); `totals.principal` —
  продажи с «погаш»/«амортиз» в примечании (входят и в `sold`); `fees` — FEE + комиссии всех операций.
* **EXAMPLE_STATE** живёт в `web/lib/portfolio-example.js` (заморожен; реэкспорт из `portfolio-analytics.js`).

## Состав индексов: `public/data/index_composition.json` (api; `python -m scripts.collect_index_composition`)

```
{"updated": ISO, "source": "ISS Мосбиржи (расчёт FinServ)", "aliases": {код на сайте: код состава},
 "indices": {код: {"kind": "equity"|"bond", "name", "as_of": "YYYY-MM-DD",
   "members": [{secid, name, weight, ff, w, cap_index}],      // по убыванию веса; у облигаций ff, w, cap_index = null
   "periods": {"1D"|"1W"|"1M"|"3M"|"6M"|"YTD"|"1Y": {from, to, index_ret, other,
       "rows": [{secid, name, ret, contrib, days, in_index_now}]}},
   "changes": [{date, "added": [{secid, name, weight}], "removed": [{secid, name}],
       "factors": [{secid, name, ff_from, ff_to, w_from, w_to}]}]   // от новых к старым, 2 года
 }}}
```

* Все веса, доходности и вклады — доли. Индексы: IMOEX, MOEXBC, MOEXEU (акции); RGBITR, RUGBITR1Y, RUGBITR5+,
  RUGBITR10Y, RUCBTRNS (облигации). `aliases`: MCFTR→IMOEX, MEBCTR→MOEXBC, MEEUTR→MOEXEU, CORP_CHAIN→RUCBTRNS.
* Акции: `contrib` — вклад в изменение ценового индекса за (from, to] по фактическим весам каждого дня
  (`core/analytics/index_composition.py`); `other = index_ret − Σ contrib`. `rows` — по убыванию `contrib`.
  `days` — торговых дней в индексе за период; `ret` — изменение цены за весь период (null — нет цены).
* Цены акций до 28.09.2026 — основной сессии (свеча × LEGALCLOSEPRICE/CLOSE): индексы тогда не учитывали вечернюю;
  с этой даты — дневные свечи. Так `ret` и `contrib` согласованы с индексом.
* Облигации: `contrib`, `other` = null; `ret` — изменение чистой цены, `index_ret` — изменение самого индекса
  (полной доходности), поэтому они не сопоставимы напрямую. `rows` — по убыванию `ret`. У RUCBTRNS `periods = {}`.
* `date` изменения — первый торговый день с новым составом или коэффициентами; `factors` у облигаций пуст.
* `web/lib/index-composition.js`: `loadIndexComposition(key, {base, fetchImpl} = {})` →
  `{code, alias, data: indices[code], updated, source}` или `null` (нет состава или файла).

## Новости

Данные: на боевом сайте `../live/news.json` (обновляется раз в 30 минут), при неудаче — `public/data/news.json`;
в демо-режиме и на localhost / 127.0.0.1 — только `public/data/news.json`. Формат:
`{updated, seen?, items: [{id, time (ISO UTC), title, text, url|null, source|null, origin_url|null, tickers: [SECID], topic, photo, important, edited, merged}]}`
(`seen` игнорируется),
`topic` — `rate | companies | bonds | commodities | market`. Записи без заголовка или времени отбрасываются; `url` необязателен (не http(s) — обнуляется),
тексты выводятся только как текст.

Картинки — `web/img/news/<photo>.jpg` и варианты `<photo>-2.jpg`, `-3.jpg`: вариант выбирается по `id` (число файлов —
`VARIANTS` в `web/js/news.js`, при добавлении картинок поправить). Неизвестный ключ или нет файла — `market.jpg`.

Где показывается (общий код — `web/js/news.js`):

- `#/news?topic=…` (`page-news.js`): вкладки тем, крупный первый материал, список с миниатюрами, «Показать ещё» по 12.
- `edited: true`: `title` — заголовок (одно предложение), `text` — абзацы через `
` (может быть пустым); поле `why` в данных игнорируется и нигде не показывается.
  `source` и `url` пустые: источник и Telegram не показываются, заголовок без ссылки; «Первоисточник» — если есть `origin_url`.
- `edited: false` или полей нет (старые записи, «Банк России»): `title` — пост целиком, абзацы через `\n`: первый — заголовок,
  остальные — текстом; источник как раньше, но название `MarketTwits` не показывается; нет `source` — в строке только дата (и «Первоисточник»), без заглушки.
- Главная: `newsFeed(items, {clamp: true})` — заголовок и текст до 3 строк с многоточием; в остальных местах — полностью.
  Вся плашка на главной — ссылка `#/news?id=<id>` (растянутая ссылка на заголовке) + подпись «Читать далее →» (всегда).
  На главной крупного первого материала нет.
- `#/news?id=<id>`: новость с этим id показывается первой, крупно, с рамкой и прокруткой; фильтр темы её не скрывает
  (смена темы убирает id); id нет в списке — обычная лента со строкой «Эта новость больше не доступна. Показаны последние.» (role="status").
- Ссылки в тексте (`linkify` в `news.js`, только в полном виде, не на главной): названия индексов из `GROUPS` каталога
  `lib/indices-catalog.js` и тикеры записи → `#/symbol/<КОД>` (страница бумаги открывает и индексы); поиск по границам слов,
  регистр учитывается, узлы создаются через `h()` (без innerHTML).
- Главная, после «Индексов и индикаторов»: до 5, строго по времени (свежие первыми).
- Карточка бумаги: блок «Новости компании» (до 5) и метки на графике цены (ссылки, подсказка по наведению и фокусу;
  выходной — на следующий торговый день, близкие метки объединяются).
- `#/my`, вкладка «Обзор»: «Новости по вашим бумагам» (до 5, по открытым позициям).

Нет новостей или файла — блоки на главной, карточке и в портфеле скрыты; в разделе — пустое состояние или сообщение
об ошибке. Время — по Москве; источник подписан, если он есть и это не канал-агрегатор; изменение «за день» в чипах — `loadShareDayChanges` (не в демо).

## Новости фондов

Скринер `#/screener/funds`: блок «Новости фондов» справа от поиска и кнопок (на узком экране — под ними), `web/js/fund-news.js`.
Источник — публичная лента Telegram-канала Investfunds, сборщик `scripts/collect_fund_news` (`core/data/fund_news.py`),
без языковой модели. Данные: `../live/fund_news.json` (`news.yml`), запасной — `public/data/fund_news.json`; загрузка — `loadNews("fund_news.json")`.
Формат: `{updated, items: [{id, time, title, text, url, logo}]}`, последние 40 записей. Убираются эмодзи (маркеры списков в начале строк
текста и пустые строки между абзацами остаются), строки из одних хэштегов и реклама Cbonds (теги с Cbonds, Cbonds в первой строке, ссылка на конгресс, `erid`, абзац про подкаст).
`logo`: `uk:<УК>` (логотип или монограмма УК), `moex`, `cbr`, `crypto`, `gov`, `fund` (значки `web/img/news-src/`,
неизвестный ключ — `fund`).
`fund` — логотип Investfunds (`fund.png`): их рэнкинги (`#рэнкингПИФ`) всегда, остальное — когда нет УК и темы. УК берётся из заголовка, иначе из первого абзаца, если там названа только одна.
В ленте — значок и заголовок; по клику — текст и ссылка на пост. Эмодзи-маркеры на странице не выводятся:
помеченные строки — пункты с меткой цвета сайта, короткая помеченная строка перед пустой — подзаголовок. Нет файла или записей — блок скрыт.

## График цены на карточке бумаги (`web/js/price-chart.js`, `web/lib/candles.js`)

Библиотека — Lightweight Charts 4.2.3 (`web/vendor/lightweight-charts.min.js`, Apache 2.0, значок TradingView не
отключаем), подключается лениво. «Рост 100 ₽» и сравнение остаются на Chart.js.

* Адрес: `m=price|growth` (по умолчанию `price`, при `cmp=` — `growth`), `k=line` (по умолчанию свечи),
  `tf=h|w|m` (по умолчанию день), `p=` — период. На графике цены период выставляет видимый диапазон, данные не режет;
  на «Часе» кнопки 5Л, 10Л и «Всё» отключены.
* `aggregateCandles(ohlc, 'D'|'W'|'M')` → `{from, dates, open, high, low, close, volume}`, `from`/`dates` — первый и
  последний торговый день свечи. Нет open/high/low во всём ряду — только линия, кнопки «Линия / Свечи» скрыты;
  отдельные пропуски заменяются ценой закрытия. `candleStep` интерфейсом больше не используется.
* `candleChange(k, i)` → `{base: 'prev'|'open', change, pct, volumePct}`: цена — к закрытию предыдущей свечи, у первой —
  к открытию; проценты долями, `volumePct` = NaN, если сравнить не с чем.
* `isOpenCandle(date, tf, now)` — последняя свеча ещё формируется (с учётом задержки ISS 15 минут): под изменением
  объёма подпись «свеча не завершена».
* `p=` действует на дне, неделе и месяце; без него неделя и месяц показывают последние 120 свечей, день — год.
* Объём свечей ISS на сплиты **не** скорректирован (цены — да; проверено на GMKN 25.03.2024). График цены берёт
  `fetchSplits` и до агрегации применяет `adjustVolume(candles, splits)`: объём до даты сплита × after/before (дневные
  и часовые). `ok: false` — подпись под легендой.
* `hasHourly(secid)` — есть ли `interval=60` в `candleborders.json` основного режима (при ошибке — `true`); нет — кнопка
  «Час» скрыта.
* `hourlyLoader(secid, {fetchImpl, till})` → `{more()}` → `{candles, done}`: за вызов одна страница
  `candles.json?interval=60&iss.reverse=true&till=…&start=N` (500 строк, новые первыми), основной режим, затем прежние
  (`candleBoardRanges`); база — `ISS_BASE`; сплиты биржа уже учла. `candles.dates` — «ГГГГ-ММ-ДД ЧЧ:ММ» МСК. Догрузка —
  при подходе к левому краю; после ошибки — только по кнопке «Повторить».
* Состояние для проверок — на `.price-box`: `data-tf`, `data-kind`, `data-count`, `data-first`, `data-last`,
  `data-from`, `data-to` (видимый диапазон; пустые, пока свечей нет), `data-markers`, `data-volume`. Кнопки: `button[data-tf]`, `button[data-zoom]`,
  поле `#price-date`, легенда `.price-legend`, заголовок новости `.price-news`.
* Метки новостей — маркеры на свечах (`newsByIndex(items, dates, from, hourly)`, `web/js/news.js`). Заголовок в
  `.price-news` — ссылка на новость (только http/https); после ухода со свечи остаётся с датой («Новость от …»), чтобы
  до ссылки можно было дойти мышью или тапом, и сбрасывается при смене таймфрейма.
* Период, выбранный в «Росте 100 ₽» или пока библиотека грузится, применяется при показе графика цены.

## Эмитенты: отчётность МСФО из ГИР БО (ветка `feature/issuers-ifrs`)

Решение владельца (12.12.2026): мультипликаторы считаем сами по консолидированной отчётности МСФО (КФО), которую
компании сдают в ГИР БО ФНС (bo.nalog.gov.ru, открытые данные, JSON API + PDF). Мультипликаторы T-Invest во вкладке
«Акции» заменяются нашими; нет отчётности — пусто (не подмешиваем T-Invest). Банки — формы 101/102 ЦБ (см. ниже «Банки»).

### Сборщик `python -m scripts.collect_issuers [--only TICKER,…] [--force] [--prices-only]` (api)
* Акции: `public/data/tinvest_shares.json` (ticker, isin). ISIN → ИНН: ISS `securities.json?q=<ISIN>` (`emitent_inn`).
  ИНН → ГИР БО: `GET https://bo.nalog.gov.ru/advanced-search/organizations/search?query=<ИНН>&page=0` → `content[0].id`;
  список КФО: `GET /nbo/organizations/<id>/kfo` → `[{period, periodTypes: {TWELVE_MONTHS|SIX_MONTHS|…: {disclosed: {id}}}}]`;
  файл: `POST /download/kfo` с JSON `{"inn","periods":[{"period":2025,"periodTypes":[{"periodType":"TWELVE_MONTHS","includeReportFiles":true}]}]}`
  → zip, внутри вложенный zip с PDF. Пауза между запросами к ГИР БО ≥ 1 с. Несколько тикеров одного ИНН — один эмитент.
* Страницы основных форм: текстовый слой PDF (PyMuPDF, регулярка заголовков форм) → иначе (скан, битые шрифты)
  миниатюры первых ~25 страниц модели с вопросом «номера страниц четырёх основных форм». Извлечение — модель
  `deepseek-v4.1-flash` Yandex AI Studio (OpenAI-совместимый `POST https://llm.api.cloud.yandex.net/v1/chat/completions`,
  `Authorization: Api-Key $YC_LLM_API_KEY`, `OpenAI-Project: $YC_FOLDER_ID`, `model: gpt://$YC_FOLDER_ID/deepseek-v4.1-flash`,
  `temperature: 0`, `reasoning_effort: "none"`, страницы JPEG ~110 dpi) — обе колонки отчёта: текущий и сравнительный период.
* Нормализация в коде (не в модели): единицы → млн руб. (EPS — руб.), знаки (dividends_paid, capex, lease_payments,
  depreciation — положительные), `shares_mln` пусто → `net_income_parent / eps_basic` (флаг `shares_derived`).
  У промежуточного отчёта сравнительная колонка баланса — на 31.12 прошлого года: в период «H1 прошлого года» идут только
  потоки (ОПиУ, ДДС), поля баланса — null.
* Проверки (не прошла — `status: "review"`, период в расчёты не идёт, на сайте помечен «на проверке»):
  1) активы = обязательства + капитал (±0,1 %); 2) |net_income_parent / shares_mln − eps_basic| ≤ 5 % (если всё есть);
  3) баланс на 31.12 из сравнительной колонки H1-отчёта = баланс годового отчёта (активы ±0,5 %); 4) валюта известна: USD/EUR/CNY пересчитываются в рубли по курсам ЦБ (баланс — на дату баланса, потоки и EPS — по среднему курсу за период), в периоде поле `fx: {currency, avg, end}`; неизвестная валюта или нет курса — на проверку.
  5) число акций против выпуска в ISS (обыкновенные + привилегированные, ISSUESIZE): ≈×1000 — ошибка единиц, масштаб
  акций и EPS правится; вне 0,15–1,3 — на проверку (проверяется при каждом обновлении цен; сопоставление с нынешним выпуском — только для периодов последних 2 лет, у старых из-за выкупа, допэмиссий и сплитов проверка масштаба ×1000 остаётся, границы 0,15–1,3 не применяются).
  Слияние периодов из разных отчётов: проверенный (`ok`) важнее сомнительного, затем собственный отчёт периода важнее сравнительной колонки, затем более новый отчёт.
* Кэш: отчёт с тем же `report_id` (ГИР БО `disclosed.id`) повторно не извлекается (кроме `--force`). Сбой сети/модели —
  прежние данные эмитента не затираются. Цены: закрытие ISS (TQBR) основной акции на концы периодов и последнее.
* Workflow: шаг в `collect-data.yml` (секреты `YC_LLM_API_KEY`, `YC_FOLDER_ID`), `continue-on-error`.

### Эмитенты без ГИР БО: сайты эмитентов (`scripts/collect_ir_reports.py`, `scripts/ir_sources.json`)
* `ir_sources.json`: `{ИНН: {ticker, name, page, reports: {"2025": pdf-url, "2025-H1": …}}}` — прямые ссылки на PDF консолидированной
  МСФО (русский/английский) с официального сайта эмитента, подобраны вручную; хэш-URL (`/upload/iblock/…`) нестабильны.
* `collect_ir(issuers, previous, has_key, force, started, tmp)` вызывается из `collect_issuers.main()` после ГИР БО;
  `report_id = "ir:" + sha1(url)[:12]` (кэш), дальше те же `extract` / `report_periods` / `merge_periods`, проверки и цены.
  Запись по одному ИНН с перечиткой файла (`save_one`); отдельный запуск: `python -m scripts.collect_ir_reports [--only …]`.
* Эмитент в файле: вместо `gir_id` — `"source": "сайт эмитента"`, `url` — страница отчётности эмитента. Валюта не RUB → `review`.
  Сайты с 403/WAF пропускаются (без обхода). Честный User-Agent проекта; e-disclosure отдаёт ZIP/RAR/7z (распаковка 7z/bsdtar).
  Файлы, которые сайт не отдаёт скриптам (TLS-отпечаток), кладутся вручную: `python -m scripts.add_ir_local ТИКЕР ПЕРИОД URL файл.pdf`
  (файл в `IR_LOCAL_DIR`, имя = sha1(url)[:12].pdf; платная модель при этом всё равно читает PDF).
* Период с полем `verified` (строка): значения сверены вручную по PDF; такой период важнее всех при `merge_periods` и не пересчитывается
  `check_shares` (выпуск ISS мог измениться из-за сплита). Банки: МСФО важнее РСБУ ЦБ (`report_id` `cbr:…`), РСБУ остаётся там, где МСФО нет.

### Банки: формы 101 и 102 Банка России (`scripts/collect_banks.py`, api)
У банков нет КФО в ГИР БО. `collect_banks(issuers, previous)` вызывается из `main()` сборщика эмитентов; отдельно —
`python -m scripts.collect_banks [--only SBER,VTBR]` (перечитывает файл и обновляет только ключи банков, запись атомарная).
* Кандидаты — акции `sector=financial` из `tinvest_shares.json`. Привязка к банку: ISS `/emitters/<EMITTER_ID>` → ОГРН;
  ЦБ `SearchByNameXML(NamePart)` по словам названия → `cregnum` с **полностью совпавшим ОГРН**, затем сверка ОГРН в
  `CreditInfoByRegCodeShortXML`. Нет совпадения — не банк, пропускается. Эмитент, у которого уже есть МСФО, не подменяется.
* SOAP 1.2 `https://www.cbr.ru/CreditInfoWebServ/CreditOrgInfo.asmx`, namespace `http://web.cbr.ru/`: даты `GetDatesForF101/F102`;
  форма 102 `Data102FXML(CredorgNumber, dt)` — `tp3`, тыс. руб. нарастающим итогом с начала года; форма 101
  `Data101FNewXML(CredorgNumber, Dt)` — строки плана А (`ap` 1 — актив, 2 — пассив, `iitg` — итоговый остаток, **тыс. руб.**; строки `ITGAP`, плана Б/В/Г и счёт 303 не берутся; сумма всех строк плана А ≈ 6,7e11 у Сбера —
  это двойной счёт (строки-группы 20/45/60 плюс подсчета, 303, 706), а не активы: активы считаются по счетам, ≈ 63,6 трлн ₽ на 01.01.2026).
* Периоды: даты 1 января (год прошлого года) и 1 июля (`H1`); ключи — те же, что у остальных эмитентов (`2024`, `2025-H1`, `2025`,
  `2026-H1`), `report_id` = `"cbr:<regnum>:<YYYY-MM-DD>"` (кэш: тот же report_id повторно не запрашивается).
* values (млн руб.): `total_assets`, `total_liabilities`, `equity_total` (= `equity_parent`) — по счетам формы 101: капитал — счета
  102–109 и 701–708 (пассив минус актив), активные семейства (20, 32, 44–47, 50–51, 60…) — в активы, пассивные (31, 40–43, 52,
  476, 615…) — в обязательства, остальные — по знаку остатка; `net_income_total/parent/parent_continuing` = символ 61101 минус 61102
  формы 102; `shares_mln` — выпуск ISS (обыкновенные + привилегированные), `eps_basic` = прибыль / акции;
  `revenue`, `operating_profit`, `cash`, `debt`, `lease*`, `cfo`, `capex`, `depreciation`, `dividends_paid`, `intangibles` — null.
* Проверки (не прошла — `review`): активы = обязательства + капитал (±0,5 %); прибыль формы 102 = результат счёта 706 формы 101
  (±1 %); число акций против ISS — как у остальных.
* Корень эмитента-банка: `"basis": "РСБУ (формы 101 и 102 Банка России)"`, `"cbr_regnum"`, `url` — страница ЦБ. Поле `basis`
  необязательное: нет — основание МСФО; UI показывает его рядом с названием периода/источника.
* Метрики: P/E, P/B, ROE, ROA, EPS, капитализация считаются; EV/EBITDA, долг, FCF — null (нет входов). Порог капитала 5 % активов
  у банков не срабатывает (капитал ≈ 10–13 % активов).

### Файл `public/data/issuers.json`
```
{ "updated": "YYYY-MM-DD", "source": "ГИР БО ФНС (bo.nalog.gov.ru), консолидированная отчётность МСФО", "unit": "млн руб.",
  "issuers": { "<ИНН>": {
    "inn", "name": "ПАО «МТС»", "basis"? /* только у банков: "РСБУ (формы 101 и 102 Банка России)" */, "ticker": "MTSS" (основная — обыкновенная), "tickers": ["MTSS"], "sector": "telecom"|null,
    "gir_id": 10433563, "url": "https://bo.nalog.gov.ru/organizations-card/<gir_id>",
    "prices": {"2024-12-31": 230.1, "2025-12-31": …, "2026-06-30": …}, "last_price": 210.5, "last_date": "YYYY-MM-DD",
    "periods": [ {                         // по возрастанию end; ключ period уникален
      "period": "2025" | "2026-H1" | "2025-9M" | "2026-Q1",  "end": "2025-12-31", "months": 12|9|6|3,
      "report_id": 2379, "from": "2025"|"2026-H1" (из какого отчёта взят период: свой или сравнительная колонка),
      "status": "ok" | "review", "issues": ["баланс не сходится: …"],
      "values": { revenue, operating_profit, net_income_total, net_income_parent, net_income_parent_continuing,
                  total_assets, total_liabilities, equity_total, equity_parent, intangibles (НМА + гудвилл), cash,
                  debt,            // кредиты, займы, облигации и проценты по ним (долг. + кратк.), БЕЗ аренды: если отчёт держит её в «заёмных средствах», вычитается
                                   // у банков нет ключей revenue, operating_profit, debt, capex (drop_bank_fields)
                                   // у страховщиков (INSURER_INNS) нет operating_profit, depreciation
                  lease,           // обязательства по аренде (долг. + кратк.)
                  lease_payments,  // выплаты по аренде за период: основная сумма (+ проценты, если ОДДС показывает их отдельной строкой)
                  cfo, capex, depreciation /* вся: ОС, НМА, права пользования */, dividends_paid,
                  eps_basic /* руб. */, shares_mln /* средневзвешенное число акций в обращении */, shares_derived: bool } } ] } } }
```
Все значения — числа или null; млн руб., кроме EPS (руб.) и shares_mln (млн шт.).
Необязательные поля: у периода `url` — ссылка на отчёт, из которого он взят; `verified` — сверено вручную (см. выше); `note` — пояснение к цифрам, видно под таблицей на странице эмитента (период остаётся обычным); `restated` — суммы этого же промежуточного
периода, пересчитанные эмитентом в периметре годового отчёта или следующего накопленного отчёта (часть бизнеса продана, сменился стандарт; null — сопоставимой суммы нет): только для LTM и разностей «год − период», «9 мес. − полугодие», «полугодие − 1 кв.»; у эмитента `pref_only: true` —
на бирже только привилегированные акции (OMZZP, TRNFP): цена не применяется, `check_shares` число акций с ISS не сверяет.

### Формулы: `issuer_metrics` в `core/analytics/metrics.py` ≡ `issuerMetrics` в `web/lib/metrics.js` (api) + «Методика»
`issuerMetrics(v, price)` → объект; v — values периода с потоками за 12 мес. (год или LTM), price — руб. за акцию или null.
Деление на ≤ 0 там, где знаменатель обязан быть положительным (прибыль в P/E, капитал в P/B, EBITDA в EV/EBITDA, FCF в
окупаемости) → null. Нет входа → null.
* `eps` = net_income_parent_continuing / shares_mln (руб.) — прибыль акционеров от продолжающейся деятельности на акцию в обращении
* `market_cap` = price × shares_mln (млн руб.); есть привилегированные (`pref` эмитента: `{ticker, shares_mln, prices{end}, last_price}` из ISS ISSUESIZE) — price × (shares_mln − pref.shares_mln) + цена префа × pref.shares_mln; третий аргумент `issuerMetrics(v, price, {shares_mln, price})`; `pe` = market_cap / net_income_parent_continuing; `payback_years` = market_cap / fcf
* `pb` = market_cap / (equity_parent − intangibles) — без нематериальных активов и гудвилла (решение владельца 12.12.2026; `intangibles` null — вычитается 0); `ps` = market_cap / revenue
* `net_debt` = debt − cash (аренда не включается); `ev` = market_cap + net_debt + (equity_total − equity_parent)
* `ebitda` = operating_profit + depreciation − lease_payments (EBITDA без эффекта МСФО 16, согласована с долгом без аренды)
* `ev_ebitda` = ev / ebitda; `nd_ebitda` = net_debt / ebitda (при ebitda ≤ 0 — null)
* `fcf` = cfo − capex − lease_payments; `fcf_yield` = fcf / market_cap
* `roe` = net_income_parent_continuing / equity_parent (ROE и P/B — null, если equity_parent < 5 % total_assets: при почти нулевом капитале показатели не информативны); `roa` = ni_all / total_assets, ni_all = net_income_total − net_income_parent + net_income_parent_continuing — вся прибыль от продолжающейся деятельности (решение 26.12.2026: один периметр с выручкой, P/E и ROE; net_income_parent null — поправки нет);
  `roic` = operating_profit × (1 − 0,25) / (equity_total + debt)  (ставка налога на прибыль 25 % с 2025 г.)
* `ebitda_margin`, `operating_margin` = operating_profit / revenue, `net_margin` = ni_all / revenue
* `debt_equity` = debt / equity_total; `payout` = dividends_paid / net_income_parent_continuing
* доли — в долях (0.12), кратные — числа, деньги — млн руб.

`ltm(fy, cur, prev)` (оба файла): потоки = fy + cur − prev (по каждому полю потоков; null, если любого нет), баланс и
shares_mln — из cur, eps_basic — null. Поля потоков: revenue, operating_profit, net_income_total, net_income_parent,
net_income_parent_continuing, lease_payments, cfo, capex, depreciation, dividends_paid.

### `web/lib/issuers.js` (api)
* `loadIssuers({base, fetchImpl}) -> {updated, source, url, issuers: [issuer…]}` (issuer — как в файле + `periods` только из файла).
* `issuerPeriods(issuer) -> [{key, label, end, months, annual: bool, status, values, price}]` — периоды отчётности
  (status ok/review) и вычисленные LTM: для каждого промежуточного периода P года N, если есть год N−1 и тот же период
  N−1 (все status ok) — key `"<P>-LTM"`, label «12 мес. до 30.06.2026», annual: true. Подписи: «2025», «1 пол. 2026»,
  «9 мес. 2025», «1 кв. 2026». price — prices[end] или null.
  Проверенный период без единой суммы пропускается (не вытесняет последний отчёт и не участвует в LTM).
* `issuerStandalone(issuer) -> [{key, label, end, months, derived, url, note, values, metrics}]` — отдельные кварталы (`2024-Q1…Q4`) и полугодия
  (`2024-H1`, `2024-H2`): потоки — разность накопленных сумм проверенных отчётов одного года, баланс — на конец периода, `eps_basic` null.
  Неотрицательные статьи (выручка, аренда, capex, амортизация, дивиденды) с минусом после вычитания — null; выручка ≤ 0 — периода нет.
* `issuerTable(issuer) -> [{key, label, annual, status, url, note, values, metrics}]` — по всем периодам; metrics = issuerMetrics
  для annual (год, LTM) и только маржи/долг/net_debt для неполных периодов (мультипликаторы — null).
* `currentMetrics(issuer) -> {period: key, label, metrics, values, shares_end} | null` — последний annual-период со status ok и last_price
  (для «Акций» и «Сейчас» на странице эмитента). Нет `shares_mln` в последнем отчёте — последнее раскрытое, дата в `shares_end` и в `label`.
  `pref_only` — цена не используется.
* `loadIssuersScreener(periodKey|null, {base, fetchImpl}) -> {updated, source, periods: [{key, label}], columns, rows}`:
  periodKey null — «Текущие» (currentMetrics, цена последняя); иначе — год/LTM по выбранному ключу (одинаковые ключи у
  всех эмитентов: "2024", "2025", "2026-H1-LTM"). Строки: `{inn, ticker, name, sector, logo, logo_color, period_label, ...metrics,
  revenue, net_income_parent_continuing, ebitda, net_debt, lease}`; columns — как у loadScreener (key, label, type, group).
* `findIssuer(issuers, tickerOrInn)` — по ИНН или любому тикеру.
* `loadScreener('stocks')`: колонки `pe, pb, ev_ebitda, roe` теперь из `currentMetrics` эмитента (T-Invest для них не
  используется), добавить `ps` и `nd_ebitda`, `report_period` — подпись из `currentMetrics` (с датой числа акций); строка получает `issuer: <тикер страницы эмитента> | null`.
  `dividend_yield` остаётся из T-Invest (это не отчётность).

### Интерфейс (site)
* Вкладка «Эмитенты» в `screenerTabs` (после «Акции»), маршрут `#/screener/issuers?p=<periodKey>`; меню «Скринеры» —
  пункт «Эмитенты». Таблица как у скринеров (сортировка, выбор колонок, поиск, CSV), над ней — выбор периода
  (`periods`), дата и источник со ссылкой на ГИР БО. Клик по эмитенту → `#/issuer/<ticker>`.
* Страница эмитента `#/issuer/<ticker>?vs=<ticker2>&p=<период>&m=<показатель>&g=<q|h>`: виды таблицы — годы, кварталы, полугодия, LTM, с начала года
  (периоды с 2021 года, под заголовком — ссылка на отчёт); график — годы + свежий LTM, кварталы или полугодия; шапка (название, тикеры — ссылки на страницы бумаг, ИНН, ссылка
  «Отчётность в ГИР БО» → url); таблица «показатель × период» (абсолютные: выручка, EBITDA, прибыль акционеров
  (продолж. деят.), активы, капитал, долг, аренда, денежные средства, FCF; мультипликаторы и рентабельность);
  периоды «на проверке» — серым с подсказкой issues; графики динамики (barChart) по выбранному показателю;
  выбор второго эмитента для сравнения — его ряды рядом на тех же графиках и в таблице текущих мультипликаторов.
* «Акции»: при наведении на название/тикер — ссылка «Эмитент →» на страницу эмитента (если row.issuer); источник
  мультипликаторов в подписи — «отчётность МСФО (ГИР БО), расчёт FinServ».
* «Методика»: раздел «Показатели эмитентов» — формулы выше, аренда и МСФО 16, продолжающаяся деятельность, LTM,
  проверки отчётов, источник.

## Симулятор трейдинга `#/simulator` (`web/lib/terminal.js`, `web/js/page-terminal.js`, `web/js/terminal-chart.js`, `web/css/simulator.css`)
- Назначение: учебный счёт 1 000 000 ₽ на прошлых свечах Мосбиржи (акции, фонды, золото и валюта в рублях). Без прогнозов и рекомендаций.
- **Без заглядывания вперёд:** на графике, в индикаторах и легенде данные до текущей свечи `s.i`; назад можно только до первой сделки или заявки, а после шага назад заявки не принимаются до самой дальней просмотренной свечи (`s.far`, код `seen`). Бэктест: сигнал по закрытию, сделка по открытию следующей.
- **Счёт:** `createAccount({start, end, cash, leverage})` → обычный объект `s`; `ctx = {data, lot, fee, dividends, rate}`. `market`, `place`, `cancel`, `setExits`, `setLeverage`, `closeNow`, `breakeven`, `reverse`,
  `qtyForRisk`, `maxQty`, `step` → `{events, gapDays} | null`, `back`, `stats`, `backtest`. Ошибки правил — `RangeError` с кодом: `seen`, `qty`, `margin`, `stop`, `take`, `trail`, `price-limit`, `price-stop`.
- **Исполнение:** рыночная — по закрытию текущей свечи; комиссия 0,05 % с каждой стороны; встречная заявка сначала закрывает позиции (по очереди открытия). На новой свече: плата за заём и дивиденды,
  открытие (разрыв: всё задетое исполняется по открытию), затем путь против чистой позиции, в её пользу и к закрытию. Для позиции, открытой внутри свечи, берётся худшее: цель в этой свече не засчитывается, стоп в её размахе засчитывается. Дивиденды и плата за заём входят в результат сделки.
- **Разбор** `review(s, ctx)` → `[{id, good, …}]` по входам (закрытие частями — одна сделка): `margin, stops, risk, average, holding, one`; по всему счёту: `costs, hold`, тексты — `REVIEW` в `page-terminal.js`; только факты, без советов.
- **Плечо** 1, 2, 3, 5: залог = стоимость позиций / плечо; средства ниже `STOP_OUT` = 50 % залога — всё закрывается по расчётной цене порога. За заёмное (покупки сверх средств и вся короткая позиция) за каждую
  календарную ночь — безрисковая ставка платформы / 365. Трейлинг-стоп двигается по закрытию свечи.
- **Индикаторы** (`INDICATORS`, `paramsError`; вид — `STYLE` в `terminal-chart.js`, окно выбора и подписи — `web/js/terminal-indicators.js`): SMA, EMA, WMA, Халла, VWAP (заново каждый день, месяц или год), Боллинджер (генеральное отклонение), Кельтнер, Дончиан, Ишимоку, Parabolic SAR, Supertrend, объём — поверх цены;
  RSI, ATR и ADX (Уайлдер), MACD, стохастик, CCI, Уильямс %R, MFI, OBV, A/D, осциллятор Чайкина, моментум, ROC, AO — каждый в своём окне с общей шкалой времени и перекрестием. Можно несколько одинаковых с разными периодами; настройки и цвета — `localStorage` `finserv.terminal.indicators`. Ряды `rows` знают только прошлое; сдвиг Ишимоку (`shift`) делает график после отсечения будущего, даты впереди условные. Новый индикатор — строка в `INDICATORS`, `STYLE`, `NAMES` и `TIPS`. Стратегии бэктеста — `STRATEGIES`.
- **Памятка** `TIPS` в `terminal-indicators.js`: когда индикатор ошибается (окно выбора и настройки). **Уроки** `LESSONS` в `page-terminal.js`: у уроков по истории `at` — последняя видимая свеча, `until` — где открывается разбор `after`, `s`, `tf`, `zoom` — бумага, свечи и масштаб, `ind` — свой набор индикаторов (`use(set)`, сохранённый набор человека не меняется).
- **Свечи:** дневные — `fetchOHLC` + `aggregateCandles` (неделя, месяц); 10 минут и час — `fetchIntraday(secid, 10 | 60, from, till)` (на бирже с конца 2011 года); лот и валюта — `fetchLot`. Незакрытая свеча отбрасывается.
- **Адрес:** `s` (тикер), `tf` (`10`, `60`, `D`, `W`, `M`), `sc` (сценарий) или `d` (своя дата). Счёт и рисунки — `localStorage` `finserv.terminal.v1`; без параметров открывается последний счёт. Челлендж не сохраняется.
- Демо-режим: свечей биржи нет, показывается сообщение.

## Портфель на истории `#/simulator/portfolio` (`web/lib/simulator.js`, `web/js/page-simulator.js`, `web/css/simulator.css`)
- Назначение: как портфель, бумага, свои доли или «Мой портфель» вели бы себя на истории. Без прогнозов и рекомендаций.
- **Расчёт** (чистые функции поверх `backtest.js`): `prepareFrame({series, bench, benchKey, rate, fee})` → `{frame, limitedBy, endsBy}` — даты только из дней торгов биржевых
  рядов (как `_calendar` в `core/analytics/portfolios.py`), служебные колонки `~bench`, `~cash`; `simulate(frame, {weights, initial, contribution, rebalance, start, end}, depositRate)` (поле `deposit` — ряд вклада или `null`);
  `stressTests` (кризисы `SCENARIOS`: даты по MCFTR, пополнения не участвуют); `rollingStarts(frame, cfg, years)` (старт с каждого месяца, `null` при < 12 окон);
  `behaviours(frame, cfg, {drop, months, parts})` (держал / паника / частями / безрисковая ставка, без пополнений); `holdingWeights(rows)` — доли из `holdings()`.
- **Данные:** ряды полной доходности через `compare.js` (`loadComparisonInstrument` + `buildComparison`), бенчмарк MCFTR, `risk_free.json`, готовые портфели — группа
  «Ленивые портфели» из `portfolios.json`. Предупреждения о выплатах показываются на странице.
- **Вклад:** `depositEquity(rate, run)` — каждый взнос на 12 месяцев по ставке месяца открытия (`loadDepositRate`, `deposit_rate.json`, ЦБ, с 01.2014), простые проценты, затем заново; вложили раньше — `null`, страница предлагает старт с 2014 года.
- **С чем сравнить** (`cmp`): `MCFTR`, `RGBITR`, `CORP_CHAIN`, `GOLD_CBR`; ключ передаётся в `prepareFrame({benchKey})`, чтобы даты золота ЦБ не считались днями торгов.
- **Адрес:** `src` (pf | asset | own | my), `p` (slug, тикер, `КЛЮЧ:доля,…`, id портфеля), `sum`, `add`, `from`, `till`, `reb`, `fee`, `cmp`, `h`, `drop`, `wait`; значения по умолчанию
  не пишутся. Состав «Моего портфеля» в адрес симулятора не попадает (кнопка «Открыть в бэктесте» передаёт доли в адрес бэктеста, как обычно). В демо «Мой портфель» не считается: нужны текущие цены.
- Новый кризис — строка в `SCENARIOS`. ponytail: даты заданы вручную, «Снижение рынка 2025-2026 годов» проверить, если индекс обновит минимум.
