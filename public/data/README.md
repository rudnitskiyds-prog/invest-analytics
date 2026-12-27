# Данные для статического сайта

Файлы обновляет `scripts/collect_data.py` по расписанию (`.github/workflows/collect-data.yml`).
Не редактируйте их вручную — изменения перезапишутся при следующем сборе.

| Файл | Что внутри |
|---|---|
| `cbr_gold.json` | Учётная цена золота Банка России, руб./г, с 2008 г. |
| `ruonia_rate.json` | Ставка RUONIA, % годовых |
| `ruonia_index.json` | Накопленный индекс денежного рынка по RUONIA (база 100) |
| `key_rate.json` | Ключевая ставка, доля годовых, с 13.09.2013 |
| `deposit_rate.json` | Средняя ставка банков по рублёвым вкладам населения от 181 дня до 1 года, доля годовых, дата — первое число месяца, с января 2014 |
| `risk_free.json` | Безрисковая ставка: доходность коротких ОФЗ (ISS RUGBITR1Y, YIELD), до 11.01.2011 — RGBEY; доля годовых, с 30.12.2002; поля `splice_date`, `sources` |
| `tinvest_shares.json` | Акции TQBR по справочнику T-Invest API: ISIN, сектор, лот, uid, флаги |
| `tinvest_etfs.json` | Фонды TQBR/TQTF: тип активов, комиссия (`fixed_commission`, % годовых), ребалансировка |
| `dividends.json` | Дивиденды по тикерам (T-Invest `GetDividends`), с 2008 г. и объявленные на год вперёд |
| `issuers.json` | Отчётность эмитентов по МСФО из ГИР БО ФНС (`scripts/collect_issuers.py`): периоды (год, полугодие), строки отчётов в млн руб., статус проверок `ok`/`review`, цены ISS на концы периодов. Формат — `web/CONTRACT.md`, «Эмитенты» |
| `fundamentals.json` | Фундаментальные показатели T-Invest `GetAssetFundamentals` (на сайте — дивидендная доходность; мультипликаторы считаются по `issuers.json`) |
| `rusetfs_funds.json` | Фонды по данным [RusETFs](https://rusetfs.com) (JSON-API скринера `https://rusetfs.com/api/v1/screener`): УК, комиссия (`commission_pct`, % годовых), СЧА (`aum_rub`, руб.), класс активов, статус торгов |
| `portfolios.json` | Портфели и стратегии: строка листинга и отчёт по каждому портфелю, месячная стоимость 100 000 ₽ (расчёт по индексам полной доходности ISS и рядам ЦБ), точки «риск — доходность»; доли — в долях |
| `npf/` | «НПФ»: составы портфелей и отчёты о структуре 33 НПФ. Не от сборщика: `python -m scripts.import_npf <html владельца>`; `manifest.json` + куски ≤ 3 МБ, формат — `web/CONTRACT.md`. Отдельно `yields.json` (доходность и активы по годам, Банк России): `python -m scripts.import_npf_yields <xlsx владельца>`, раздел `yields` в `manifest.json` |
| `macro.json` | Бегущая строка главной: ключевая ставка, RUONIA, USD/EUR/CNY (ЦБ), IMOEX (ISS), золото, инфляция г/г; у позиции `value`, `prev`, `change`, `as_of`, `stale` (устарела — не показывать); формат — `web/CONTRACT.md` |
| `bond_quotes.json` | Лёгкий файл котировок ОФЗ (TQOB) из `screener_bonds.json`: `items{SECID:{price_pct, price_rub, facevalue, yield, maturity_date}}` (`price_rub` = цена в ₽ = `price_pct × facevalue / 100`) |
| `blog.json` | Блог: `{updated, source:"FinServ", topics[{id,label}], posts[{slug,title,topic,topic_label,description,date_label,featured,cover{file,sheet,x,y},lead,figures[{label,value}],body_html,sources[{title,url}],read_min}]}`. Не от сборщика: `python -m scripts.import_blog <html владельца>`; обложки — `web/img/blog/`; формат — `web/CONTRACT.md` |
| `fund_benchmarks.json` | Сопоставление «фонд → индекс» для TD/TE. Не от сборщика данных: сделано из таблицы пользователя «ПДУ индексных фондов» (Excel), правится вручную. Поля: `ticker` (null у ОПИФ), `isin`, `name`, `issuer`, `index_code`, `index_name`, `strategy` (`passive`/`active`), `commission_pct` и `pdu_limit_pct` (% годовых), `aum_rub`, `asset_type`; необязательное `mapping_note` — ручная пометка о сомнительном сопоставлении |
| `cbr_funds.json` | Витрина ПИФ Банка России (`python -m scripts.import_cbr_funds`). `fee_uk_pct` — вознаграждение УК, `fee_total_pct` — УК + инфраструктура + прочие расходы (для «не более» — верхняя граница), % СЧА в год; null, если хотя бы одна ставка в тексте не однозначна (суммы в рублях, ступени по СЧА, несколько ставок); `income_payout` — паи дают право на доход. Колонка «Комиссия» скринера и `commission_pct` в `fund_tracking.json`: RusETFs → T-Invest → `fee_total_pct` |
| `fund_categories.json` | Класс активов фонда `{as_of, funds{ISIN: класс}}` из выгрузки рэнкинга ПИФ (колонка «Объект инвестирования»). Не от сборщика: `python -m scripts.fund_categories <файл.xlsx>`. Перекрывает класс RusETFs в скринере и на странице фонда |
| `fund_aum.json` | СЧА биржевых фондов из iNAV (`CAPITALIZATION`), в рублях: значения в валюте iNAV пересчитаны по курсу ЦБ на дату; `currency` — исходная валюта |
| `fund_tracking.json`, индексы в валюте | RUCEU, RUEUESG (USD) и RUCNYTR (CNY) пересчитываются в рубли по курсу ЦБ того же торгового дня; поле `index_currency` |
| `screener_bonds.json` | Облигации TQOB/TQCB. `yield` = null вне диапазона −10 %…100 % и у выпусков без оборота за день (если торги дня уже идут) |
| `zpif_stats.json` | Коэффициенты ПИФ по биржевым ценам; фонды с неликвидным рядом не включаются (сделки менее чем в 90 % месяцев, скачок > 50 % за месяц, расхождение с доходностью пая по ЦБ за 12 мес. > 25 п.п.) |
| `fund_tracking.json` | Tracking Difference / Tracking Error индексных фондов (`python -m scripts.collect_fund_tracking`, нужна сеть и `ISS_CA_BUNDLE`). Корень: `updated`, `source`, `history_years` (глубина «всего периода», лет), `periods` (`1M,3M,6M,1Y,all`), `funds[]`, `skipped[{ticker,reason}]`. Фонд: поля из `fund_benchmarks.json`, `price_basis` (`inav` — расчётная стоимость пая Мосбиржи, `market` — биржевая цена закрытия), `quality_note` (null или текст: слабая связь с индексом, TD далёк от комиссии, нет iNAV, скачок в iNAV, `mapping_note`), `first_date`, `last_date`, `periods{период:{fund_ret, index_ret, td_total (за период, доли), fund_ret_ann, index_ret_ann, td_ann, td_net_ann, te_ann, sd_fund, sd_index, r2, n_obs, years}}`, `series{dates, fund_nav100, index_nav100, td_daily}` за последний год. Все доходности и TD/TE — в долях (0,0117 = 1,17 %); `commission_pct`/`pdu_limit_pct` — в процентах. iNAV берётся за основную сессию (`tradingsession=1` в ISS): так он сопоставим с индексом MCFTR и ценой закрытия; значение ISS по умолчанию включает дополнительную сессию и повторяет MCF2TR, поэтому для бенчмарка MCF2TR берётся оно (если ряда за основную сессию нет — тоже оно, с пометкой «iNAV за все сессии»). Файл не перезаписывается, если посчитано меньше половины прошлых фондов |
| `uk_nav.json` | Стоимость пая и СЧА ПИФ без биржевых данных — с сайтов УК (`python -m scripts.collect_uk_nav`, нужна сеть; парсеры — `core/data/uk_nav.py`). у фондов с выплатой дохода `cagr, volatility, max_drawdown, sharpe, sortino` = null. `funds{ISIN:{uk, source_url, nav_date, aum_rub, nav[[дата, стоимость пая]] — последние 3 года, последняя точка месяца, rf, cagr, volatility, max_drawdown, sharpe, sortino, months}}` (коэффициенты — `ranking.symbol_metrics`, от 12 мес., доли), `failed{УК: причина}`. История копится от запуска к запуску; при нуле фондов файл не меняется |
| `fund_structure.json` | Структура портфеля ПИФ с сайтов УК (`python -m scripts.collect_fund_structure`, нужна сеть; парсеры — `core/data/uk_structure.py`, robots.txt проверяется для каждого адреса). `funds{ISIN:{uk, source_url, as_of, by_class, by_sector, by_country, by_currency, top}}` — группа `[{name, pct}]` в процентах или `null` (классы/отрасли/страны/валюты/топ-позиции — что УК публикует), `failed{УК: причина}`, `not_found{УК: число фондов без структуры}`. При нуле фондов файл не меняется |
| `index_composition.json` | Состав индексов Мосбиржи, вклад акций в движение ценового индекса, изменения состава за 2 года (`python -m scripts.collect_index_composition`, нужна сеть и `ISS_CA_BUNDLE`; формат — `web/CONTRACT.md`) |
| `status.json` | Результат последнего сбора по каждому источнику |

Файлы T-Invest собираются только при заданном секрете `TINVEST_TOKEN` (токен только на чтение);
без него в `status.json` у этих источников `"skipped": true`. Справочник RusETFs токена не требует;
метрики сайта RusETFs (Шарп, Сортино, VaR) не сохраняются — коэффициенты платформа считает сама.

Ряды котировок Мосбиржи сюда не попадают: браузер получает их напрямую из ISS. В `fundamentals.json`
есть отдельные рыночные показатели из T-Invest (капитализация, максимум и минимум за 52 недели).
