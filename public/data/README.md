# Данные для статического сайта

Файлы обновляет `scripts/collect_data.py` по расписанию (`.github/workflows/collect-data.yml`).
Не редактируйте их вручную — изменения перезапишутся при следующем сборе.

| Файл | Что внутри |
|---|---|
| `cbr_gold.json` | Учётная цена золота Банка России, руб./г, с 2008 г. |
| `ruonia_rate.json` | Ставка RUONIA, % годовых |
| `ruonia_index.json` | Накопленный индекс денежного рынка по RUONIA (база 100) |
| `key_rate.json` | Ключевая ставка, доля годовых, с 13.09.2013 |
| `risk_free.json` | Безрисковая ставка: доходность коротких ОФЗ (ISS RUGBITR1Y, YIELD), до 11.01.2011 — RGBEY; доля годовых, с 30.12.2002; поля `splice_date`, `sources` |
| `tinvest_shares.json` | Акции TQBR по справочнику T-Invest API: ISIN, сектор, лот, uid, флаги |
| `tinvest_etfs.json` | Фонды TQBR/TQTF: тип активов, комиссия (`fixed_commission`, % годовых), ребалансировка |
| `dividends.json` | Дивиденды по тикерам (T-Invest `GetDividends`), с 2008 г. и объявленные на год вперёд |
| `fundamentals.json` | Фундаментальные показатели и мультипликаторы (T-Invest `GetAssetFundamentals`) |
| `rusetfs_funds.json` | Фонды по данным [RusETFs](https://rusetfs.com) (JSON-API скринера `https://rusetfs.com/api/v1/screener`): УК, комиссия (`commission_pct`, % годовых), СЧА (`aum_rub`, руб.), класс активов, статус торгов |
| `portfolios.json` | Портфели и стратегии: строка листинга и отчёт по каждому портфелю, месячная стоимость 100 000 ₽ (расчёт по индексам полной доходности ISS и рядам ЦБ), точки «риск — доходность»; доли — в долях |
| `npf/` | «НПФ»: составы портфелей и отчёты о структуре 33 НПФ. Не от сборщика: `python -m scripts.import_npf <html владельца>`; `manifest.json` + куски ≤ 3 МБ, формат — `web/CONTRACT.md`. Отдельно `yields.json` (доходность и активы по годам, Банк России): `python -m scripts.import_npf_yields <xlsx владельца>`, раздел `yields` в `manifest.json` |
| `macro.json` | Бегущая строка главной: ключевая ставка, RUONIA, USD/EUR/CNY (ЦБ), IMOEX (ISS), золото, инфляция г/г; у позиции `value`, `prev`, `change`, `as_of`, `stale` (устарела — не показывать); формат — `web/CONTRACT.md` |
| `bond_quotes.json` | Лёгкий файл котировок ОФЗ (TQOB) из `screener_bonds.json`: `items{SECID:{price_pct, price_rub, facevalue, yield, maturity_date}}` (`price_rub` = цена в ₽ = `price_pct × facevalue / 100`) |
| `blog.json` | Блог: `{updated, source:"FinServ", topics[{id,label}], posts[{slug,title,topic,topic_label,description,date_label,featured,cover{file,sheet,x,y},lead,figures[{label,value}],body_html,sources[{title,url}],read_min}]}`. Не от сборщика: `python -m scripts.import_blog <html владельца>`; обложки — `web/img/blog/`; формат — `web/CONTRACT.md` |
| `status.json` | Результат последнего сбора по каждому источнику |

Файлы T-Invest собираются только при заданном секрете `TINVEST_TOKEN` (токен только на чтение);
без него в `status.json` у этих источников `"skipped": true`. Справочник RusETFs токена не требует;
метрики сайта RusETFs (Шарп, Сортино, VaR) не сохраняются — коэффициенты платформа считает сама.

Ряды котировок Мосбиржи сюда не попадают: браузер получает их напрямую из ISS. В `fundamentals.json`
есть отдельные рыночные показатели из T-Invest (капитализация, максимум и минимум за 52 недели).
