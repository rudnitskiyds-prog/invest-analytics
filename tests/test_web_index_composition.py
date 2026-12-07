"""Веб: блок «Состав индекса» на #/symbol/<код> в демо-режиме; файл подменён, сеть закрыта."""
from __future__ import annotations

import json

import pytest

from tests.test_web_smoke import TIMEOUT, browser, demo, server  # noqa: F401  (фикстуры)


def _index(kind):
    bond = kind == "bond"
    member = {"secid": "AAA", "name": "Бумага А", "weight": 1.0, "ff": None if bond else 0.5,
              "w": None if bond else 1.0, "cap_index": None}
    row = {"secid": "AAA", "name": "Бумага А", "ret": 0.1, "contrib": None if bond else 0.05, "days": 21,
           "in_index_now": True}
    gone = {**row, "secid": "BBB", "name": "Бумага Б", "ret": None, "contrib": None if bond else -0.02,
            "in_index_now": False}
    return {"kind": kind, "name": "Тестовый индекс", "as_of": "2026-12-04", "members": [member],
            "periods": {"1M": {"from": "2026-11-04", "to": "2026-12-04", "index_ret": 0.03,
                               "other": None if bond else 0.0, "rows": [row, gone]}},
            "changes": [{"date": "2026-11-10", "added": [{"secid": "AAA", "name": "Бумага А", "weight": 1.0}],
                         "removed": [{"secid": "BBB", "name": "Бумага Б"}], "factors": []}]}


FILE = {"updated": "2026-12-04T00:00:00+00:00", "source": "тест", "aliases": {"MCFTR": "IMOEX", "CORP_CHAIN": "RUCBTRNS"},
        "indices": {"IMOEX": _index("equity"), "RUGBITR5+": _index("bond"), "RUCBTRNS": {**_index("bond"), "periods": {}}}}


@pytest.mark.parametrize("key", ["MCFTR", "RUGBITR5+", "RUCBTRNS"])
def test_composition_block(demo, key):
    demo.page.route("**/public/data/index_composition.json", lambda r: r.fulfill(
        status=200, content_type="application/json", body=json.dumps(FILE, ensure_ascii=False)))
    demo.goto("?demo=1", f"#/symbol/{key}")
    page = demo.page
    # страница может перерисоваться после загрузки расчётных модулей — ждём готовый блок, а не первый .ic-table
    page.wait_for_function("() => { const b = document.querySelector('#sym-composition');"
                           " return b && b.querySelector('.ic-table') && b.innerText.includes('Бумага А'); }", timeout=TIMEOUT)
    page.wait_for_load_state("networkidle")
    page.wait_for_selector("#sym-composition .ic-table", timeout=TIMEOUT)
    text = page.locator("#sym-composition").inner_text()
    assert "Бумага А" in text and "Ребалансировки".lower() in text.lower()
    assert not any(bad in text for bad in ("NaN", "undefined", "null"))
    if key == "MCFTR":
        assert "состав взят из индекса IMOEX" in text and "+5,00 п.п." in text and "-2,00 п.п." in text.replace("−", "-")
        assert "выбыла из индекса" in text
    if key == "RUGBITR5+":
        assert "чистой цены" in text and "п.п." not in text and "состав взят" not in text
    demo.check_clean()


def test_composition_block_without_file(demo):
    demo.page.route("**/public/data/index_composition.json", lambda r: r.fulfill(status=404, body="no"))
    demo.goto("?demo=1", "#/symbol/MCFTR")
    demo.page.wait_for_selector("#sym-composition .no-data", timeout=TIMEOUT)
    assert "пока не загружен" in demo.page.locator("#sym-composition").inner_text()
