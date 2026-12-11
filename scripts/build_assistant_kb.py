"""База ассистента из public/data -> functions/assistant/kb/: короткие тексты (overview/macro/portfolios.txt, идут в каждый запрос)
и db.json — таблицы по ВСЕМ данным платформы, из которых модель берёт строки через инструменты (functions/assistant/tools.py).
Запускается при выкладке (deploy-yc.yml) перед упаковкой функции; в git результат не коммитим.
Единицы: столбцы *_pct — проценты числом (12.3 = 12,3 %), *_mln_rub / *_bln_rub — млн/млрд руб."""
import json
import re
import sys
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


def funds():
    """Биржевые фонды. Название — как в скринере фондов (web/lib/screener.js): витрина ЦБ по ISIN, иначе T-Invest, иначе RusETFs.
    Заблокированные и закрытые фонды скринер не показывает — их нет и здесь."""
    stats, track = load("symbol_stats")["items"], {f["ticker"]: f for f in load("fund_tracking")["funds"]}
    bench = {f["ticker"]: f for f in load("fund_benchmarks")}
    cbr = {c["isin"]: c for c in load("cbr_funds")["funds"] if c.get("isin")}
    tin = {t["ticker"]: t for t in load("tinvest_etfs")["data"]}
    rows = []
    for f in load("rusetfs_funds")["data"]:
        t = f["ticker"]
        if f.get("trade_status") in ("Заблокирован", "Закрыт") or re.match(r"finex", (tin.get(t) or {}).get("name") or f["name"], re.I):
            continue
        st, b = stats.get(t, {}), bench.get(t, {})
        isin = (tin.get(t) or {}).get("isin") or f.get("isin")
        name = (cbr.get(isin) or {}).get("name") or (tin.get(t) or {}).get("name") or f["name"]
        p1 = (track.get(t, {}).get("periods") or {}).get("1Y") or {}
        rows.append([t, tx(name, 120), tx(f.get("issuer"), 30), f.get("asset_class"), f.get("asset_subclass"), f.get("region"), f.get("currency"),
                     f.get("commission_pct"), r(f.get("aum_rub"), 1, 1e-6), pc(st.get("cagr"), 1), pc(st.get("volatility"), 1),
                     pc(st.get("max_drawdown"), 1), r(st.get("sharpe")), tx(b.get("index_name"), 50), b.get("strategy"),
                     pc(p1.get("td_ann")), pc(p1.get("te_ann")), f.get("trade_status")])
    cols = ["ticker", "name", "issuer", "asset_class", "asset_subclass", "region", "currency", "commission_pct", "aum_mln_rub", "cagr_pct",
            "volatility_pct", "max_drawdown_pct", "sharpe", "index_name", "strategy", "tracking_diff_1y_pct", "tracking_error_1y_pct", "trade_status"]
    return table("Биржевые фонды (БПИФ/ETF), как в скринере фондов: полное название, УК, комиссия, СЧА, риск-доходность (по истории), индекс", cols, rows)


def pif():
    cols = ["isin", "name", "type", "category", "uk", "strategy", "fee_total_pct", "fee_uk_pct", "ret_1m_pct", "ret_3m_pct", "ret_6m_pct", "ret_12m_pct"]
    rows = [[f["isin"], tx(f["name"], 120), f["type"], f["category"], tx(f.get("uk"), 40), f.get("strategy"), f.get("fee_total_pct"), f.get("fee_uk_pct"),
             pc(f.get("ret_1m"), 1), pc(f.get("ret_3m"), 1), pc(f.get("ret_6m"), 1), pc(f.get("ret_12m"), 1)] for f in load("cbr_funds")["funds"]]
    return table("Все ПИФ по данным Банка России (открытые, закрытые, интервальные, биржевые): тип, УК, полная комиссия, доходность пая", cols, rows)


def stocks():
    st, fu = load("symbol_stats")["items"], load("fundamentals")["data"]
    cols = ["ticker", "name", "sector", "cagr_pct", "volatility_pct", "max_drawdown_pct", "sharpe", "score", "pe", "pb", "ps", "ev_ebitda", "roe_pct",
            "net_margin_pct", "debt_equity", "dividend_yield_pct", "market_cap_bln_rub", "beta", "free_float_pct"]
    rows = []
    for s in load("tinvest_shares")["data"]:
        t = s["ticker"]; v, f = st.get(t, {}), fu.get(t, {})
        rows.append([t, tx(s["name"], 40), s.get("sector"), pc(v.get("cagr"), 1), pc(v.get("volatility"), 1), pc(v.get("max_drawdown"), 1), r(v.get("sharpe")),
                     r(v.get("score"), 0), f.get("pe"), f.get("pb"), f.get("ps"), f.get("ev_ebitda"), f.get("roe"), f.get("net_margin"), f.get("debt_equity"),
                     f.get("dividend_yield_ttm"), r(f.get("market_cap"), 1, 1e-9), f.get("beta"), pc(f.get("free_float"), 0)])
    return table("Акции: рейтинг FinServ (score 0–100) и риск-доходность по истории, мультипликаторы, дивидендная доходность, капитализация, сектор", cols, rows)


def dividends():
    rows = [[t, d["record_date"], d["value"], d.get("currency"), d.get("yield_value")] for t, ds in load("dividends")["data"].items() for d in ds if not d.get("cancelled")]
    return table("Дивиденды по акциям: дата закрытия реестра, размер на акцию, доходность к цене, %", ["ticker", "record_date", "value", "currency", "yield_pct"], rows)


def bonds():
    cols = ["id", "name", "type", "yield_pct", "coupon_pct", "maturity_date", "offer_date", "price_pct", "duration_years", "currency"]
    rows = [[b["secid"], tx(b["name"], 40), "ОФЗ" if b["board"] == "TQOB" else "корп.", pc(b["yield"], 1), pc(b.get("coupon_pct"), 2), b.get("maturity_date"),
             b.get("offer_date"), r(b.get("price_pct")), r((b.get("duration_days") or 0) / 365, 1), b.get("face_currency")]
            for b in load("screener_bonds")["data"] if b.get("yield") is not None and b["yield"] <= 0.3]  # доходность выше 30 % при ключевой 14 % — бумаги в дефолте/реструктуризации, не «самые доходные»
    return table("Облигации (ОФЗ и корпоративные) с известной доходностью к погашению", cols, rows)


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
        "npf_market": table("НПФ: активы рынка по кварталам", ["fund", "date", "assets_bln_rub", "reserves_bln_rub", "accum_bln_rub"], mk_rows),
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
    return table("Макро-показатели (ЦБ, Мосбиржа)", ["label", "value", "unit", "change", "as_of"],
                 [[tx(i["label"], 40), i["value"], i.get("unit"), i.get("change"), i.get("as_of")] for i in load("macro")["items"]])


def blog_news():
    posts = [[tx(p["title"], 120), p.get("topic_label"), p.get("date_label"), tx(p.get("description"), 220)] for p in load("blog")["posts"]]
    news = [[n.get("time"), tx(n["title"], 140), tx(n.get("text"), 300)] for n in load("news")["items"]]
    return {"blog": table("Статьи блога платформы", ["title", "topic", "date", "description"], posts),
            "news": table("Новости рынка на платформе", ["time", "title", "text"], news)}


def build_db():
    """Таблица, которую не удалось собрать (сменилась схема данных), пропускается с предупреждением: остальные работают."""
    db = {}
    parts = [("funds", funds), ("pif", pif), ("stocks", stocks), ("dividends", dividends), ("bonds", bonds), ("deposits", deposits),
             ("portfolios", portfolios), ("index_members", index_members), ("macro", macro), ("npf", npf), ("blog_news", blog_news)]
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
