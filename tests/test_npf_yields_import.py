"""scripts/import_npf_yields.py и реальный public/data/npf/yields.json: сопоставление, единицы, валидация, детерминизм. Без сети."""
from __future__ import annotations

import copy
import hashlib
import json
import shutil
from pathlib import Path

import pytest

from scripts import import_npf_yields as iy

NPF = Path(__file__).resolve().parent.parent / "public" / "data" / "npf"
H_RES = ("Доходность размещения средств пенсионных резервов за вычетом вознаграждения", "Доходность размещения средств пенсионных резервов до выплаты вознаграждения")


@pytest.fixture(scope="module")
def Y():
    return json.loads((NPF / "yields.json").read_text(encoding="utf-8"))


def test_real_file_structure(Y):
    iy.validate(Y)
    meta = json.loads((NPF / "meta.json").read_text(encoding="utf-8"))
    matched = [f["id"] for f in Y["funds"] if f["matched"]]
    assert matched == [f["id"] for f in meta["funds"]] and len(matched) == 33     # все 33, в порядке meta
    assert Y["years"] == list(range(2013, 2026)) and list(Y["metrics"]) == list(iy.METRICS)
    assert all(f["id"].startswith("x-") for f in Y["funds"] if not f["matched"])
    data = (NPF / "yields.json").read_bytes()
    assert len(data) <= iy.MAX_FILE
    man = json.loads((NPF / "manifest.json").read_text(encoding="utf-8"))["yields"]
    assert man == {"name": "yields.json", "built": Y["built"], "bytes": len(data), "records": len(Y["funds"]),
                   "sha256": hashlib.sha256(data).hexdigest()}


def test_real_reference_numbers(Y):
    F = {f["id"]: f["rows"] for f in Y["funds"]}
    assert F["psb"]["2025"] == {"assets": 22047825218.44, "reserves": 16657754311.11, "y_res_net": 16.82, "y_res_gross": 20.33,
                                "y_res_calc": 15.23, "accum": 4057987746.42, "y_acc_net": 15.8, "y_acc_gross": 20.48, "y_acc_accounts": 16.04}
    s = F["sber"]["2025"]
    assert (s["y_res_net"], s["y_res_gross"], s["y_res_calc"]) == (12.67, 14.8, 12.13) and s["assets"] == 1267760740732.91
    assert F["sber"]["2013"]["y_acc_accounts"] is None and F["sber"]["2013"]["y_res_net"] is not None   # в 2013 только одна доходность
    assert F["alfa"]["2025"]["accum"] is None and F["alfa"]["2025"]["y_acc_net"] is None                  # «0»/«-» → null, не 0
    assert sorted(F["psb"]) == [str(y) for y in range(2013, 2026)]            # «Гефест» 2013–2023 влит в psb (ALIASES)
    assert not any("gefest" in i for i in F)


def test_real_ranges(Y):
    for f in Y["funds"]:
        for yr, r in f["rows"].items():
            assert any(v is not None for v in r.values())
            for k, v in r.items():
                if v is not None:
                    assert v >= 0 if k in iy.MONEY else -100 <= v <= 200, (f["id"], yr, k, v)
                if k in iy.BASE and v is not None:
                    assert r[iy.BASE[k]], (f["id"], yr, k)          # доходность без суммы не бывает


@pytest.mark.parametrize("a, b", [
    ("АО «НПФ Сбербанка»", "Акционерное общество «Негосударственный Пенсионный Фонд Сбербанка»"),
    ("АО НПФ ПСБ4", "АО «НПФ ПСБ»"),
    ("АО «Ханты-Мансийский НПФ»", "Акционерное общество «Ханты-Мансийский негосударственный пенсионный фонд»"),
    ('АО "НПФ "БУДУЩЕЕ"', "НПФ «Будущее»"),
    ("Негосударствен-ный Пенсионный Фонд Наследие", "ЗАО «НПФ «Наследие»"),
    ("Некоммеpческая организация ЛУКОЙЛ-ГАPАНТ", "НО ЛУКОЙЛ ГАРАНТ"),
])
def test_norm_key_equal(a, b):
    assert iy.norm_key(a) == iy.norm_key(b)


def test_norm_key_distinct():
    assert iy.norm_key("АО «НПФ ГАЗФОНД»") != iy.norm_key("АО «НПФ ГАЗФОНД пенсионные накопления»")
    assert iy.norm_key("АО НПФ «Пенсионные решения»") != iy.norm_key("АО НПФ «Решения»")
    assert iy.norm_key('Негосударственный пенсионный фонд "Сберегательный"') != iy.norm_key(
        'Негосударственный пенсионный фонд "Негосударственный Сберегательный Пенсионный Фонд"')


def test_classify_by_meaning():
    assert iy.classify("Активы, тыс. руб.1 \n") == "assets" and iy.classify("Акьтвы  фонда (тыс. рублей)*") == "assets"
    assert iy.classify("Пенсионные резервы\n(тыс. рублей) ***") == "reserves"
    assert iy.classify("Пенсионные накопления (тыс. рублей, рыночная стоимость) **") == "accum"
    assert iy.classify(H_RES[0]) == "y_res_net" and iy.classify(H_RES[1]) == "y_res_gross"
    assert iy.classify("Результат размещения средств пенсионных резервов на основании данных…") == "y_res_calc"
    assert iy.classify("Доходность инвестирования средств пенсионных накоплений, отражающая результаты инвестирования на счетах застрахованных лиц3") == "y_acc_accounts"
    assert iy.classify("Доходность инвестирования средств пенсионных накоплений за минусом вознаграждения") == "y_acc_net"
    assert iy.classify("Доходность размещения средств пенсионных резервов с начала года***") == "y_res_net"
    assert iy.classify("Сокращенное фирменное наименование") is None


def _xlsx(tmp_path, sheets):
    openpyxl = pytest.importorskip("openpyxl")
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for year, rows in sheets.items():
        ws = wb.create_sheet(str(year))
        ws.append([None] * 6)
        ws.append(["Наименование НПФ", "Активы, тыс. руб.", "Пенсионные резервы, тыс. руб.", H_RES[0], "Пенсионные накопления, тыс. руб.",
                   "Доходность инвестирования средств пенсионных накоплений за вычетом вознаграждения"])
        for r in rows:
            ws.append(r)
    p = tmp_path / "d.xlsx"
    wb.save(p)
    return p


def test_import_synthetic(tmp_path):
    p = _xlsx(tmp_path, {
        2024: [["АО «НПФ Сбербанка»", 1000.5, 400, "5,5", 600, 7.25],
               ["АО НПФ «Новый»3", 10, "-", "-", 0, 0],                                  # пустое → null; сноска убрана
               ["Итого по НПФ", 1010, 400, None, 600, None],
               ["* примечание", None, None, None, None, None]],
        2025: [["Акционерное общество «Негосударственный пенсионный фонд Сбербанка»", 2000, 900, "abc", 1100, 8],
               ["АО НПФ «Новый»", 20, 5, 1.5, 0, 9.9]],                                  # 9.9 при накоплениях 0 → null
    })
    warns = []
    y = iy.build(p, NPF / "meta.json", warn=warns.append, built="2026-01-01")
    F = {f["id"]: f for f in y["funds"]}
    assert y["years"] == [2024, 2025] and set(F) == {"sber", "x-novyi"} and not F["x-novyi"]["matched"] and F["x-novyi"]["name"] == "НПФ «Новый»"
    assert F["sber"]["rows"]["2024"]["assets"] == 1000500 and F["sber"]["rows"]["2024"]["y_res_net"] == 5.5     # тыс.→₽, запятая
    assert F["sber"]["rows"]["2025"]["y_res_net"] is None and any("abc" in w for w in warns)
    assert F["x-novyi"]["rows"]["2024"]["reserves"] is None and F["x-novyi"]["rows"]["2024"]["accum"] is None
    assert F["x-novyi"]["rows"]["2025"]["y_acc_net"] is None and any("9.9" in w for w in warns)
    assert not any("Итого" in str(f) for f in y["funds"])


def test_import_rejects_duplicates_and_quarantines_outliers(tmp_path):
    dup = _xlsx(tmp_path, {2024: [["АО «НПФ Альфа»", 1, 1, 1, 0, 0], ["НПФ «Альфа» (АО)", 1, 1, 1, 0, 0]]})
    with pytest.raises(ValueError, match="дубль"):
        iy.build(dup, NPF / "meta.json", warn=lambda m: None)
    out = _xlsx(tmp_path, {2024: [["АО «НПФ Альфа»", 1000, 1000, 250, 0, 0]]})
    warns = []
    y = iy.build(out, NPF / "meta.json", warn=warns.append)
    assert y["funds"][0]["rows"]["2024"]["y_res_net"] is None and any("вне диапазона" in w for w in warns)


def test_split_legal_entities_in_one_year(tmp_path):
    p = _xlsx(tmp_path, {2015: [['НЕГОСУДАРСТВЕННЫЙ ПЕНСИОННЫЙ ФОНД "СУРГУТНЕФТЕГАЗ"', 10, 5, 1, 0, 0],
                                ["Открытое акционерное общество «Негосударственный пенсионный фонд «Сургутнефтегаз»", 20, 10, 2, 5, 3]]})
    y = iy.build(p, NPF / "meta.json", warn=lambda m: None)
    F = {f["id"]: f for f in y["funds"]}
    assert F["surgut"]["rows"]["2015"]["assets"] == 20000 and F["x-surgutneftegaz-ne-ao"]["rows"]["2015"]["assets"] == 10000


def test_validate_rejects(Y):
    for mut, msg in [
        (lambda y: y["funds"][0]["rows"]["2025"].__setitem__("y_res_net", 250), "вне диапазона"),
        (lambda y: y["funds"][0]["rows"]["2025"].__setitem__("assets", -1), "отрицательная"),
        (lambda y: y["funds"][0]["rows"]["2025"].__setitem__("assets", "1"), "ожидалось число"),
        (lambda y: y["funds"].append(copy.deepcopy(y["funds"][0])), "дубль"),
        (lambda y: y["funds"][0]["rows"].__setitem__("2030", y["funds"][0]["rows"]["2025"]), "вне years"),
        (lambda y: y["funds"][0].__setitem__("matched", False), "matched"),
        (lambda y: y.__setitem__("years", [2013, 2015]), "подряд"),
    ]:
        bad = copy.deepcopy(Y)
        mut(bad)
        with pytest.raises(ValueError, match=msg):
            iy.validate(bad)


def test_write_is_deterministic_and_keeps_built(Y, tmp_path):
    for n in ("manifest.json", "meta.json"):
        shutil.copy(NPF / n, tmp_path / n)
    i1 = iy.write(Y, tmp_path)
    b1 = (tmp_path / "yields.json").read_bytes()
    assert b1 == (NPF / "yields.json").read_bytes() and i1["sha256"] == hashlib.sha256(b1).hexdigest()
    i2 = iy.write({**Y, "built": "2030-01-01"}, tmp_path)           # данные те же → built прежний
    assert (tmp_path / "yields.json").read_bytes() == b1 and i2 == i1
    man = json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8"))
    assert man["files"] == json.loads((NPF / "manifest.json").read_text(encoding="utf-8"))["files"]   # остальное не тронуто
    with pytest.raises(ValueError, match="manifest.json"):
        iy.write(Y, tmp_path / "empty")


def test_import_npf_keeps_yields_section(tmp_path):
    from scripts import import_npf as imp
    from tests.test_npf_import import _load_db
    shutil.copy(NPF / "manifest.json", tmp_path / "manifest.json")
    (tmp_path / "yields.json").write_bytes((NPF / "yields.json").read_bytes())
    imp.write(_load_db(), tmp_path)
    assert (tmp_path / "yields.json").exists()
    assert json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8"))["yields"]["name"] == "yields.json"


def test_zero_yield_stubs_and_gefest_alias_and_predecessors(tmp_path, monkeypatch, Y):
    p = _xlsx(tmp_path, {2024: [["АО «НПФ Сбербанка»", 1000, 500, 0, 500, 5],             # y_res_net == 0.0 при резервах → заглушка
                                ["НПФ «Гефест»", 10, 5, 1.5, 0, 0]],
                         2025: [["НПФ ПСБ", 20, 5, 2, 0, 0], ["НПФ «Новый»", 30, 5, 3, 0, 0]]})
    warns = []
    y = iy.build(p, NPF / "meta.json", warn=warns.append, built="2026-01-01")
    F = {f["id"]: f for f in y["funds"]}
    assert F["sber"]["rows"]["2024"]["y_res_net"] is None and any("заглушка" in w and "sber" in w for w in warns)
    assert sorted(F["psb"]["rows"]) == ["2024", "2025"] and not any("prev" in f for f in y["funds"])     # Гефест→psb, prev нет
    monkeypatch.setattr(iy, "PREDECESSORS", {"psb": ["x-novyi"]})
    y2 = iy.build(p, NPF / "meta.json", warn=lambda m: None, built="2026-01-01")
    assert {f["id"]: f for f in y2["funds"]}["psb"]["prev"] == ["x-novyi"]
    monkeypatch.setattr(iy, "PREDECESSORS", {"psb": ["x-net"]})
    with pytest.raises(ValueError, match="PREDECESSORS"):
        iy.build(p, NPF / "meta.json", warn=lambda m: None)


def test_alias_and_name_in_same_year_not_merged(tmp_path):
    p = _xlsx(tmp_path, {2024: [["НПФ ПСБ", 20, 5, 2, 0, 0], ["НПФ «Гефест»", 30, 5, 3, 0, 0]]})
    warns = []
    y = iy.build(p, NPF / "meta.json", warn=warns.append)
    F = {f["id"]: f for f in y["funds"]}
    assert F["psb"]["rows"]["2024"]["assets"] == 20000 and F["x-gefest"]["rows"]["2024"]["assets"] == 30000
    assert any("одном году" in w for w in warns)


def test_real_no_zero_yield_stubs(Y):
    for f in Y["funds"]:
        for yr, r in f["rows"].items():
            assert r["y_res_net"] != 0 and r["y_res_calc"] != 0, (f["id"], yr)
    F = {f["id"]: f["rows"] for f in Y["funds"]}
    assert F["aviapolis"]["2024"]["y_res_calc"] is None and F["atomgarant"]["2024"]["y_res_calc"] is None
