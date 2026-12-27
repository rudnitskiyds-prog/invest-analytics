"""База ассистента из public/data -> functions/assistant/kb/: короткие тексты (overview/macro/portfolios.txt, идут в каждый запрос)
и db.json — таблицы по ВСЕМ данным платформы, из которых модель берёт строки через инструменты (functions/assistant/tools.py).
Акции, фонды и облигации считает код сайта (scripts/assistant_rows.mjs, нужен Node). Запускается при выкладке (deploy-yc.yml) перед упаковкой функции; в git результат не коммитим.
Единицы: столбцы *_pct — проценты числом (12.3 = 12,3 %), *_mln_rub / *_bln_rub — млн/млрд руб."""
import functools
import html
import json
import re
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
OUT = ROOT / "functions" / "assistant" / "kb"


def load(name):
    return json.loads((DATA / f"{name}.json").read_text(encoding="utf-8"))


def r(v, d=2, k=1.0):
    """Число или None, округлённое (для компактности db.json)."""
    return None if v is None or isinstance(v, bool) else round(v * k, d)


def pc(v, d=2):
    return r(v, d, 100)


def tx(v, w=80):
    return re.sub(r"\s+", " ", str(v)).strip()[:w] if v is not None else None


def table(title, cols, rows):
    return {"title": title, "cols": cols, "rows": rows}


@functools.cache
def site():
    """Строки скринеров акций, фондов, облигаций и эмитентов, посчитанные кодом сайта: цифры помощника равны цифрам на экране."""
    out = subprocess.run(["node", str(ROOT / "scripts" / "assistant_rows.mjs")], capture_output=True, text=True, encoding="utf-8", timeout=120)
    if out.returncode:
        raise RuntimeError(out.stderr[-500:])
    return json.loads(out.stdout)


def risk(x, *stats):
    """Срок истории в годах и риск-доходность строки скринера. Срок — из файла, по которому они посчитаны."""
    months = next((s["months"] for s in stats if s and s.get("months")), None) if x["cagr"] is not None or x["volatility"] is not None else None
    return [r(months, 1, 1 / 12), pc(x["cagr"], 1), pc(x["volatility"], 1), pc(x["max_drawdown"], 1), r(x["sharpe"]), r(x["score"], 0)]


RISK = ["history_years", "cagr_pct", "volatility_pct", "max_drawdown_pct", "sharpe", "score"]
RISK_NOTE = "риск-доходность — расчёт FinServ по ISS MOEX за history_years лет (не больше 10), другого срока в таблице нет"


def funds():
    st, zp, un = load("symbol_stats")["items"], load("zpif_stats")["items"], load("uk_nav")["funds"]
    ru = {f["ticker"]: f for f in load("rusetfs_funds")["data"]}
    rows = [[x["secid"], x["isin"], tx(x["name"], 120), tx(x["issuer"], 30), x["fund_type"],
             "да" if ru.get(x["secid"], {}).get("trade_status") == "Торгуется" else "нет", x["asset_class"], ru.get(x["secid"], {}).get("asset_subclass"), x["strategy"],
             pc(x["commission"], 4), r(x["aum_rub"], 1, 1e-6), tx(x["bench_doc"], 70), pc(x["td_1y"]), pc(x["te_1y"]), pc(x["ret_1m"], 1), pc(x["ret_3m"], 1),
             pc(x["ret_6m_cbr"], 1), pc(x["ret_12m"], 1), *risk(x, st.get(x["secid"]), zp.get(x["isin"]), un.get(x["isin"])),
             "да" if (x["special"] or "").startswith("Заблокирован") else "нет", tx(x["special"], 60)] for x in site()["funds"]]
    cols = ["ticker", "isin", "name", "issuer", "fund_type", "traded", "asset_class", "asset_subclass", "strategy", "commission_pct", "aum_mln_rub", "benchmark",
            "tracking_diff_1y_pct", "tracking_error_1y_pct", "ret_1m_pct", "ret_3m_pct", "ret_6m_pct", "ret_12m_pct", *RISK, "blocked", "notes"]
    return table("Фонды, как в скринере сайта: биржевые (fund_type = Биржевой; traded = да — БПИФ торгуется на бирже), открытые, закрытые, интервальные; УК, комиссия и СЧА (RusETFs, Банк России, сайты УК), "
                 f"доходность пая за 1–12 мес. (Банк России); {RISK_NOTE}", cols, rows)


def stocks():
    st, fu, iss = load("symbol_stats")["items"], load("fundamentals")["data"], {x["ticker"]: x for x in site()["issuers"]}
    rows = []
    for x in site()["stocks"]:
        i = iss.get(x["issuer"]) or {}
        rows.append([x["secid"], tx(x["name"], 40), x["sector"], *risk(x, st.get(x["secid"])), x["report_period"],
                     *(r(x[k]) for k in ("pe", "pb", "ps", "ev_ebitda", "nd_ebitda")), pc(x["roe"], 1), pc(i.get("net_margin"), 1), r(i.get("debt_equity")),
                     r(i.get("market_cap"), 1, 1e-3), pc(x["dividend_yield"]), pc((fu.get(x["secid"]) or {}).get("free_float"), 0)])
    cols = ["ticker", "name", "sector", *RISK, "report_period", "pe", "pb", "ps", "ev_ebitda", "net_debt_ebitda", "roe_pct", "net_margin_pct", "debt_equity",
            "market_cap_bln_rub", "dividend_yield_pct", "free_float_pct"]
    return table(f"Акции, как в скринере сайта: score — рейтинг FinServ 0–100; {RISK_NOTE}; мультипликаторы и капитализация — расчёт FinServ по отчётности МСФО за report_period; "
                 "дивидендная доходность за 12 мес. — T-Invest", cols, rows)


def dividends():
    rows = [[t, d["record_date"], d["value"], d.get("currency"), d.get("yield_value")] for t, ds in load("dividends")["data"].items() for d in ds if not d.get("cancelled")]
    return table("Дивиденды по акциям: дата закрытия реестра, размер на акцию, доходность к цене, %", ["ticker", "record_date", "value", "currency", "yield_pct"], rows)


def bonds():
    cols = ["id", "name", "type", "yield_pct", "coupon_pct", "maturity_date", "offer_date", "price_pct", "duration_years", "currency", "listing_level"]
    rows = [[x["secid"], tx(x["name"], 40), x["type"], pc(x["yield"], 1), pc(x["coupon_pct"]), x["maturity_date"], x["offer_date"], r(x["price_pct"]),
             r(x["duration_days"], 1, 1 / 365), x["face_currency"], x["listing_level"]] for x in site()["bonds"]]
    return table("Облигации, как в скринере сайта (ISS MOEX): type — ОФЗ или Корпоративная; доходность к погашению или оферте, пусто — нет сделок", cols, rows)


def issuers():
    """Годовая отчётность и LTM по всем периодам, как в скринере «Эмитенты»."""
    bln = ("revenue", "ebitda", "net_income_parent_continuing", "net_debt", "fcf", "market_cap")
    share = ("roe", "net_margin", "ebitda_margin", "fcf_yield", "payout")
    rows = [[x["ticker"], tx(x["name"], 60), x["period"], *(r(x[k], 1, 1e-3) for k in bln), *(r(x[k]) for k in ("pe", "pb", "ps", "ev_ebitda", "nd_ebitda", "debt_equity")),
             *(pc(x[k], 1) for k in share)] for x in site()["issuer_periods"]]
    cols = ["ticker", "name", "period", "revenue_bln_rub", "ebitda_bln_rub", "net_income_bln_rub", "net_debt_bln_rub", "fcf_bln_rub", "market_cap_bln_rub",
            "pe", "pb", "ps", "ev_ebitda", "net_debt_ebitda", "debt_equity", "roe_pct", "net_margin_pct", "ebitda_margin_pct", "fcf_yield_pct", "payout_pct"]
    return table("Отчётность эмитентов по МСФО за прошлые годы: period — год (2024) или 12 месяцев до конца квартала (2026-H1-LTM); выручка, прибыль, долг, "
                 "мультипликаторы по цене на конец периода; у банков нет выручки, EBITDA и долга", cols, rows)


def fund_structure():
    names, rows = {f["isin"]: f["name"] for f in load("cbr_funds")["funds"]}, []
    for isin, f in load("fund_structure")["funds"].items():
        for key, kind in (("by_class", "класс"), ("by_sector", "отрасль"), ("by_country", "страна"), ("by_currency", "валюта"), ("top", "бумага")):
            rows += [[isin, tx(names.get(isin), 120), f.get("as_of"), kind, tx(x.get("name"), 60), r(x.get("pct"))] for x in f.get(key) or []]
    return table("Состав фондов по данным УК: kind — класс, отрасль, страна, валюта или бумага (крупнейшие позиции), доля в фонде, %",
                 ["isin", "name", "as_of", "kind", "item", "share_pct"], rows)


def key_rate():
    """Периоды действия ставки: одна строка на каждое значение."""
    rows = []
    for d, v in load("key_rate")["data"]:
        if rows and rows[-1][2] == pc(v):
            rows[-1][1] = d
        else:
            rows.append([d, d, pc(v)])
    for a, b in zip(rows, rows[1:]):
        a[1] = str(date.fromisoformat(b[0]) - timedelta(days=1))  # до дня перед изменением: выходные и праздники не выпадают
    return table("История ключевой ставки Банка России: ставка действовала с date_from до date_to", ["date_from", "date_to", "rate_pct"], rows[::-1])


def indices():
    rows, years = [], []
    for x in load("indices")["items"]:
        rows.append([x["key"], tx(x["name"], 60), x.get("class"), *(pc(x.get(k), 1) for k in ("ret_ytd", "ret_1y", "cagr_5y", "cagr_10y", "volatility_1y", "max_drawdown")), x.get("since")])
        last = {}
        for d, v in x["series"]:
            last[int(d[:4])] = v
        ys = sorted(last)[:-1]  # текущий год не закончен: он в ret_ytd_pct
        years += [[x["key"], tx(x["name"], 60), y, pc(last[y] / last[y - 1] - 1, 1)] for y in ys if y - 1 in last]
    return {"indices": table("Индексы: доходность с начала года, за год, среднегодовая за 5 и 10 лет, волатильность за год, просадка за последние 10 лет по месяцам; since — начало истории индекса",
                             ["index", "name", "class", "ret_ytd_pct", "ret_1y_pct", "cagr_5y_pct", "cagr_10y_pct", "volatility_1y_pct", "max_drawdown_10y_pct", "since"], rows),
            "index_years": table("Индексы: доходность за каждый календарный год, %", ["index", "name", "year", "return_pct"], years)}


def npf_holdings():
    names = {s["isin"]: s["name"] for s in load("tinvest_shares")["data"] if s.get("isin")}
    short = lambda s: re.sub(r"(?i)публичное акционерное общество", "ПАО", re.sub(r"(?i)общество с ограниченной ответственностью", "ООО", s or ""))
    rows = [[tx(x["fund"], 50), x["kind"], x["date"], x["cls"], tx(names.get(x["isin"]) or short(x["issuer"]) or x["name"], 60), tx(x["name"], 40), x["isin"],
             r(x["value"], 1, 1e-6), pc(x["share"])] for x in site()["npf_holdings"]]
    return table("Бумаги в портфелях НПФ на последнюю дату раскрытия: asset_class — Акции, ОФЗ и госбумаги, Корп. облигации и др.; доля в портфеле резервов или накоплений, %",
                 ["fund", "kind", "date", "asset_class", "name", "security", "isin", "value_mln_rub", "share_pct"], rows)


def docs():
    """Страница «Методика» (web/index.html, без формул) и словарь терминов сайта (web/js/glossary.js)."""
    page = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    page = re.sub(r'<math display="block">.*?</math>', "", page[page.index('id="panel-method"'):page.index('id="method-dynamic"')], flags=re.S)
    rows, topic = [], "Обозначения"
    for tag, inner in re.findall(r"<(h3|p|li)\b[^>]*>(.*?)</\1>", page, flags=re.S):
        text = tx(html.unescape(re.sub(r"<[^>]+>", "", inner)), 900)
        if tag == "h3":
            topic = text
        elif text:
            rows.append([topic, text])
    terms = re.findall(r'^  \w+: \{ term: "(.*?)", short: "(.*?)" \}', (ROOT / "web" / "js" / "glossary.js").read_text(encoding="utf-8"), flags=re.M)
    return table("Методика платформы (как считаются показатели, безрисковая ставка, отчётность, вклады, допущения бэктеста) и словарь терминов; ищи через contains",
                 ["topic", "text"], rows + [list(t) for t in terms])


def deposits():
    d = load("deposits")
    f = {k: i for i, k in enumerate(d["fields"])}
    cell = lambda v: d["strings"][v] if isinstance(v, int) else v
    cols = ["bank", "name", "term_days", "rate_pct", "min_amount_rub", "capitalization", "payout", "replenish", "withdraw", "online", "new_clients_only"]
    yn = lambda v: "да" if v else "нет"
    rows = [[tx(d["banks"][x[f["bank"]]]["name"], 40), tx(cell(x[f["name"]]), 50), x[f["term_days"]], pc(x[f["rate"]], 2), x[f["amount_min"]],
             x[f["capitalization"]], x[f["payout"]], yn(x[f["replenish"]]), yn(x[f["withdraw"]]), yn(x[f["online"]]), yn(x[f["new_clients_only"]])]
            for x in d["rows"] if x[f["rate"]] is not None and x[f["term_days"]]]
    return table("Банковские вклады (Сравни, Банки.ру, Финуслуги): ставка, срок, минимальная сумма, условия", cols, rows)


def npf():
    base = DATA / "npf"
    ld = lambda n: json.loads((base / f"{n}.json").read_text(encoding="utf-8"))
    meta, yl, struct, quarterly = ld("meta"), ld("yields"), ld("struct"), ld("market-quarterly")
    names = [f["name"] for f in meta["funds"]]
    year_rows = []
    for fd in yl["funds"]:
        if fd.get("matched"):
            for yr, x in fd["rows"].items():
                year_rows.append([tx(fd["name"], 50), int(yr), r(x.get("assets"), 1, 1e-9), r(x.get("reserves"), 1, 1e-9), r(x.get("accum"), 1, 1e-9),
                                  x.get("y_res_net"), x.get("y_acc_net")])
    cls = [c["s"] for c in meta["classes"]]
    last = {}
    for x in struct:
        k = (x["f"], x["k"])
        if k not in last or x["d"] > last[k]["d"]:
            last[k] = x
    st_rows = [[tx(names[fi], 50), "резервы" if kind == 0 else "накопления", x["d"], cls[i], v]
               for (fi, kind), x in sorted(last.items()) for i, v in zip(x["r"][0::2], x["r"][1::2])]
    mk_rows = [[tx(fd["name"], 50), q["date"], r(fd.get("assets"), 1, 1e-9), r(fd.get("reserves"), 1, 1e-9), r(fd.get("accum"), 1, 1e-9)]
               for q in quarterly for fd in q["funds"]]
    return {
        "npf_years": table("НПФ по годам (Банк России): активы, резервы, накопления и доходность за вычетом вознаграждения, % годовых",
                           ["fund", "year", "assets_bln_rub", "reserves_bln_rub", "accum_bln_rub", "yield_reserves_pct", "yield_accum_pct"], year_rows),
        "npf_structure": table("НПФ: структура портфеля по классам активов на последнюю дату раскрытия, % (резервы и накопления отдельно)",
                               ["fund", "kind", "date", "asset_class", "share_pct"], st_rows),
        "npf_market": table(f"НПФ: активы рынка по кварталам, последняя дата {max(q['date'] for q in quarterly)}", ["fund", "date", "assets_bln_rub", "reserves_bln_rub", "accum_bln_rub"], mk_rows),
    }


def portfolios():
    rows = []
    for v in load("portfolios")["items"].values():
        x, rep = v["row"], v["report"]
        rows.append([tx(x["name"], 40), x.get("group"), tx(rep.get("rules"), 160), pc(x.get("cagr_10y"), 1), pc(x.get("cagr_all"), 1), pc(x.get("max_drawdown"), 1),
                     pc(x.get("volatility_1y"), 1), pc(x.get("fee"), 2), r(x.get("sharpe")), x.get("since")])
    return table("Готовые портфели и стратегии платформы (расчёт на истории)",
                 ["name", "group", "rules", "cagr_10y_pct", "cagr_all_pct", "max_drawdown_pct", "volatility_1y_pct", "fee_pct", "sharpe", "since"], rows)


def index_members():
    rows = [[code, tx(ix.get("name"), 40), m["secid"], tx(m["name"], 30), pc(m["weight"], 2)] for code, ix in load("index_composition")["indices"].items() for m in ix.get("members", [])]
    return table("Состав индексов Мосбиржи: доля бумаги в индексе, %", ["index", "index_name", "ticker", "name", "weight_pct"], rows)


def macro():
    names = ", ".join(i["label"] for i in load("macro")["items"])  # модель ищет строку по названию: «USD» ничего не найдёт
    return table(f"Макро-показатели на последнюю дату (ЦБ, Мосбиржа), строки label: {names}", ["label", "value", "unit", "change", "as_of"],
                 [[tx(i["label"], 40), i["value"], i.get("unit"), i.get("change"), i.get("as_of")] for i in load("macro")["items"]])


def blog_news():
    posts = [[tx(p["title"], 120), p.get("topic_label"), p.get("date_label"), tx(p.get("description"), 220)] for p in load("blog")["posts"]]
    news = [[n.get("time"), tx(n["title"], 140), tx(n.get("text"), 300)] for n in load("news")["items"]]
    fund_news = [[n.get("time"), tx(n["title"], 140), tx(n.get("text"), 400)] for n in load("fund_news")["items"]]
    return {"fund_news": table("Новости паевых фондов и УК (канал Investfunds), новые сверху", ["time", "title", "text"], fund_news),
            "blog": table("Статьи блога платформы в порядке блога: первая строка — последняя статья", ["title", "topic", "date", "description"], posts),
            "news": table("Новости рынка на платформе", ["time", "title", "text"], news)}


def build_db():
    """Таблица, которую не удалось собрать (сменилась схема данных), пропускается с предупреждением: остальные работают."""
    db = {}
    parts = [("funds", funds), ("stocks", stocks), ("dividends", dividends), ("bonds", bonds), ("deposits", deposits),
             ("portfolios", portfolios), ("index_members", index_members), ("macro", macro), ("issuers", issuers), ("fund_structure", fund_structure), ("key_rate", key_rate), ("indices", indices),
             ("npf_holdings", npf_holdings), ("docs", docs), ("npf", npf), ("blog_news", blog_news)]
    for key, fn in parts:
        try:
            res = fn()
            db.update({key: res} if "cols" in res else res)
        except Exception as e:  # noqa: BLE001
            print(f"::warning::таблица {key} для ассистента не собрана: {type(e).__name__}: {e}", file=sys.stderr)
    return db


OVERVIEW = ("## Разделы платформы FinServ\nГлавная и поиск бумаг; страница бумаги /symbol/ТИКЕР; сравнение /compare; готовые портфели (/portfolios/lazy, /portfolios/strategies); "
            "инструменты /tools (бэктест, граница Марковица, коэффициенты, ребалансировка, налоги); скринеры акций, фондов, облигаций и вкладов; НПФ (/npf); блог; методика /docs. "
            "Данные: ISS Мосбиржи, Банк России, T-Invest, RusETFs, Сравни, Банки.ру, Финуслуги.\n")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    db = build_db()
    if not db:
        sys.exit("база ассистента пуста")
    (OUT / "db.json").write_text(json.dumps(db, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (OUT / "overview.txt").write_text(OVERVIEW, encoding="utf-8")
    for k, t in db.items():
        print(f"{k}: {len(t['rows'])} строк", file=sys.stderr)
    print(f"db.json: {(OUT / 'db.json').stat().st_size // 1024} КБ", file=sys.stderr)


if __name__ == "__main__":
    main()
