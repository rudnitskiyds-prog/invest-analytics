"""Сжатая база знаний ассистента из public/data -> functions/assistant/kb/*.txt (строки через «|»).
Запускается при выкладке (deploy-yc.yml) перед упаковкой функции; в git результат не коммитим.
Числа записаны так, как их показывает сайт: проценты — числом без знака % (единица в заголовке), СЧА — млн руб."""
import json
import re
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "public" / "data"
OUT = Path(__file__).resolve().parent.parent / "functions" / "assistant" / "kb"


def load(name):
    return json.loads((DATA / f"{name}.json").read_text(encoding="utf-8"))


def n(v, d=2, k=1.0):
    """Число по-русски (запятая) или пусто."""
    if v is None or isinstance(v, bool):
        return ""
    return f"{v * k:.{d}f}".replace(".", ",")


def s(v, w=60):
    return re.sub(r"[|\n\r]+", " ", str(v or "")).strip()[:w]


def table(title, head, rows):
    return f"## {title}\n{head}\n" + "\n".join("|".join(x or "" for x in r) for r in rows) + "\n"


def funds():
    stats, rus = load("symbol_stats")["items"], load("rusetfs_funds")["data"]
    rows = []
    for r in sorted(rus, key=lambda r: r.get("commission_pct") if r.get("commission_pct") is not None else 99):
        st = stats.get(r["ticker"], {})
        rows.append([r["ticker"], s(r["name"]), s(r.get("issuer"), 25), s(r.get("asset_class"), 20), n(r.get("commission_pct")),
                     n(r.get("aum_rub"), 0, 1e-6), n(st.get("cagr"), 1, 100), n(st.get("max_drawdown"), 1, 100), n(st.get("sharpe"))])
    out = table("Биржевые фонды (БПИФ/ETF), отсортированы по комиссии от низкой",
                "тикер|название|УК|класс активов|комиссия, % год.|СЧА, млн руб.|CAGR, %|макс. просадка, %|Шарп", rows)
    cbr = [r for r in load("cbr_funds")["funds"] if r.get("fee_total_pct") is not None]
    cbr.sort(key=lambda r: r["fee_total_pct"])
    out += "\n" + table("Все ПИФ по данным Банка России с известной полной комиссией, по возрастанию комиссии",
                        "ISIN|название|тип|УК|стратегия|полная комиссия, % год.|доходность 12 мес., %",
                        [[r["isin"], s(r["name"], 55), r["type"], s(r.get("uk"), 25), s(r.get("strategy"), 12),
                          n(r["fee_total_pct"]), n(r.get("ret_12m"), 1, 100)] for r in cbr])
    return out


def stocks():
    st, fu = load("symbol_stats")["items"], load("fundamentals")["data"]
    sec = {r["ticker"]: r.get("sector") for r in load("tinvest_shares")["data"]}
    rows = []
    for t, v in sorted(st.items(), key=lambda kv: -(kv[1].get("score") or 0)):
        if v.get("class") != "share":
            continue
        f = fu.get(t, {})
        rows.append([t, s(v["name"], 30), s(sec.get(t), 15), n(v.get("cagr"), 1, 100), n(v.get("volatility"), 1, 100),
                     n(v.get("max_drawdown"), 1, 100), n(v.get("sharpe")), n(v.get("score"), 0), n(f.get("pe"), 1),
                     n(f.get("pb"), 1), n(f.get("dividend_yield_ttm"), 1), n(f.get("market_cap"), 1, 1e-9)])
    return table("Акции (рейтинг FinServ по риск-доходности, от лучшего)",
                 "тикер|название|сектор|CAGR, %|волатильность, %|макс. просадка, %|Шарп|рейтинг 0-100|P/E|P/B|див. доходность, %|капитализация, млрд руб.", rows)


def bonds():
    rows = []
    for r in load("screener_bonds")["data"]:
        if r.get("yield") is None or r.get("face_currency") not in (None, "RUB", "SUR"):
            continue
        rows.append(r)
    ofz = [r for r in rows if r["board"] == "TQOB"]
    corp = sorted((r for r in rows if r["board"] != "TQOB"), key=lambda r: -r["yield"])
    fmt = lambda r: [r["secid"], s(r["name"], 30), "ОФЗ" if r["board"] == "TQOB" else "корп.", n(r["yield"], 1, 100),
                     n(r.get("coupon_pct"), 1, 100) if r.get("coupon_pct") is not None else "", s(r.get("maturity_date"), 10),
                     n(r.get("price_pct"), 1), n((r.get("duration_days") or 0) / 365, 1)]
    return table("Облигации в рублях с известной доходностью, по убыванию доходности: ОФЗ, затем корпоративные",
                 "код|название|тип|доходность к погашению, %|купон, %|погашение|цена, % номинала|дюрация, лет",
                 [fmt(r) for r in sorted(ofz, key=lambda r: -r["yield"]) + corp])


def deposits():
    d = load("deposits")
    f = {k: i for i, k in enumerate(d["fields"])}
    banks, strs = d["banks"], d["strings"]
    cell = lambda v: strs[v] if isinstance(v, int) else v
    rows = [r for r in d["rows"] if r[f["rate"]] is not None and r[f["term_days"]]]
    out = f"Вклады: {len(rows)} предложений, {len(banks)} банков; источники: " + ", ".join(f"{x['name']} ({x['count']})" for x in d["sources"]) + ".\n"
    for lo, hi, name in ((0, 120, "до 4 месяцев"), (121, 240, "5-8 месяцев"), (241, 500, "около года"), (501, 5000, "от 1,5 лет")):
        pick = sorted((r for r in rows if lo <= r[f["term_days"]] <= hi), key=lambda r: -r[f["rate"]])[:40]  # все 2800 предложений не влезают в окно быстрой модели (65 тыс. токенов)
        out += "\n" + table(f"Вклады, срок {name}: 40 лучших по ставке",
                            "банк|вклад|срок, дней|ставка, % год.|мин. сумма, руб.|капитализация|пополнение",
                            [[s(banks[r[f["bank"]]]["name"], 30), s(cell(r[f["name"]]), 35), str(r[f["term_days"]]), n(r[f["rate"]], 2, 100),
                              str(r[f["amount_min"]] or ""), str(r[f["capitalization"]] or ""), "да" if r[f["replenish"]] else "нет"] for r in pick])
    return out


def portfolios():
    rows = []
    for k, v in load("portfolios")["items"].items():
        r, rep = v["row"], v["report"]
        rows.append([s(r["name"], 40), s(r.get("group"), 20), s(rep.get("rules"), 140), n(r.get("cagr_10y"), 1, 100), n(r.get("cagr_all"), 1, 100),
                     n(r.get("max_drawdown"), 1, 100), n(r.get("volatility_1y"), 1, 100), n(r.get("fee"), 2, 100), s(r.get("since"), 10)])
    return table("Готовые портфели платформы (расчёт на истории)",
                 "портфель|группа|состав и ребалансировка|CAGR 10 лет, %|CAGR за всё время, %|макс. просадка, %|волатильность 1 год, %|комиссия фондов, %|с даты", rows)


def macro():
    d = load("macro")
    out = table("Макро (ЦБ, Мосбиржа)", "показатель|значение|единица|изменение|на дату",
                [[s(i["label"], 40), n(i["value"], 2), s(i["unit"], 10), n(i.get("change"), 2), s(i.get("as_of"), 10)] for i in d["items"]])
    return out


def npf():
    """НПФ: доходность и активы по годам (Банк России), последний квартал рынка и структура портфеля по классам активов."""
    base = DATA / "npf"
    ld = lambda name: json.loads((base / f"{name}.json").read_text(encoding="utf-8"))
    meta, yl, struct, quarterly = ld("meta"), ld("yields"), ld("struct"), ld("market-quarterly")
    years = yl["years"][-3:]
    rows = []
    for f in yl["funds"]:
        if not f.get("matched"):
            continue
        y = f["rows"]
        cell = lambda key, scale=1.0: [n((y.get(str(yr)) or {}).get(key), 1 if key.startswith("y_") else 0, scale) for yr in years]
        rows.append([s(f["name"], 40)] + cell("assets", 1e-9) + cell("y_res_net") + cell("y_acc_net"))
    rows.sort(key=lambda r: -float((r[1:4][-1] or "0").replace(",", ".")))
    head = "фонд|" + "|".join(f"активы {yr}, млрд руб." for yr in years) + "|" + "|".join(f"доходность резервов {yr}, %" for yr in years) \
           + "|" + "|".join(f"доходность накоплений {yr}, %" for yr in years)
    out = table("НПФ: активы и доходность по годам (Банк России; доходность за вычетом вознаграждения, % годовых; фонды по убыванию активов)", head, rows)
    last, names = {}, {i: f["name"] for i, f in enumerate(meta["funds"])}
    for x in struct:
        k = (x["f"], x["k"])
        if k not in last or x["d"] > last[k]["d"]:
            last[k] = x
    cls = [c["s"] for c in meta["classes"]]
    srows = []
    for (fi, kind), x in sorted(last.items()):
        pairs = sorted(zip(x["r"][0::2], x["r"][1::2]), key=lambda p: -p[1])[:4]
        srows.append([names[fi], "резервы" if kind == 0 else "накопления", x["d"], "; ".join(f"{cls[i]} {n(v, 1)} %" for i, v in pairs)])
    out += "\n" + table("НПФ: крупнейшие классы активов в портфеле (последняя дата раскрытия)", "фонд|средства|дата|классы активов, доля", srows)
    q = quarterly[-1]
    out += "\n" + table(f"НПФ: активы на {q['date']} (рынок)", "фонд|активы, млрд руб.|резервы, млрд руб.|накопления, млрд руб.",
                         [[s(f["name"], 40), n(f["assets"], 1, 1e-9), n(f.get("reserves"), 1, 1e-9), n(f.get("accum"), 1, 1e-9)]
                          for f in sorted(q["funds"], key=lambda f: -(f.get("assets") or 0))])
    return out


def overview():
    blog = load("blog")["posts"]
    return ("## Разделы платформы FinServ\n"
            "Главная и поиск бумаг; страница бумаги /symbol/ТИКЕР; сравнение /compare; готовые портфели (/portfolios/lazy, /portfolios/strategies); "
            "инструменты /tools (бэктест, граница Марковица, коэффициенты, ребалансировка, налоги); скринеры акций, фондов, облигаций и вкладов; "
            "НПФ (/npf, 33 фонда); блог; методика /docs. Данные: ISS Мосбиржи, Банк России, T-Invest, RusETFs, Сравни, Банки.ру, Финуслуги.\n"
            "## Статьи блога\n" + "\n".join(s(p["title"], 90) for p in blog) + "\n")


TOPICS = {"overview": overview, "macro": macro, "portfolios": portfolios, "funds": funds, "stocks": stocks, "bonds": bonds, "deposits": deposits, "npf": npf}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, fn in TOPICS.items():
        text = fn()
        (OUT / f"{name}.txt").write_text(text, encoding="utf-8")
        print(f"{name}: {len(text)} знаков", file=sys.stderr)


if __name__ == "__main__":
    main()
