"""
Эталоны Python для паритета web/lib/deposits.js (tests/web/deposits.test.mjs): множитель G, эффективная
ставка «за срок» и APY, доход — core.analytics.deposits на фиксированных входах ->
tests/fixtures/deposits_reference.json.

    python -m tests.web.make_deposits_reference

Перегенерировать при любой правке формул в core/analytics/deposits.py (формулы живут парой с
web/lib/deposits.js). tests/test_deposits.py::test_deposits_reference_is_up_to_date следит, чтобы файл
совпадал с тем, что считает Python сейчас. Сеть не нужна.
"""
from __future__ import annotations

import json
from pathlib import Path

from core.analytics import deposits as dep

OUT = Path(__file__).resolve().parent.parent / "fixtures" / "deposits_reference.json"

# (ставка, срок в днях, капитализация, сумма): целые и дробные m·T, все виды капитализации,
# короткие и длинные сроки, нулевая ставка
CASES = [
    (0.16, 181, "monthly", 500_000),
    (0.16, 181, "none", 500_000),
    (0.16, 365, "annual", 100_000),
    (0.16, 365, "monthly", 100_000),
    (0.16, 365, "daily", 100_000),
    (0.145, 91, "quarterly", 1_000_000),
    (0.145, 91, "none", 1_000_000),
    (0.12, 31, "monthly", 10_000),
    (0.12, 1, "daily", 10_000),
    (0.0505, 1825, "semiannual", 10_000),
    (0.0818, 1110, "monthly", 30_000),
    (0.1227, 370, "monthly", 30_000),
    (0.11, 1095, "annual", 250_000),
    (0.135, 61, "daily", 3_000_000),
    (0.2, 548, "quarterly", 123_456.78),
    (0.0, 181, "monthly", 500_000),
    (0.0, 181, "none", 500_000),
    (0.6, 3660, "daily", 1),
]


def build() -> dict:
    cases = []
    for rate, term, cap, amount in CASES:
        cases.append({
            "rate": rate, "term_days": term, "capitalization": cap, "amount": amount,
            "growth": dep.growth_factor(rate, term, cap),
            "eff_simple": dep.effective_rate_simple(rate, term, cap),
            "eff_apy": dep.effective_rate_apy(rate, term, cap),
            "income": dep.deposit_income(amount, rate, term, cap),
        })
    return {
        "_note": "генератор: python -m tests.web.make_deposits_reference (core/analytics/deposits.py)",
        "cap_per_year": dict(dep.CAP_PER_YEAR),
        "cases": cases,
    }


def main() -> None:
    OUT.write_text(json.dumps(build(), ensure_ascii=False, indent=1, allow_nan=False) + "\n", encoding="utf-8")
    print(f"записано: {OUT}")


if __name__ == "__main__":
    main()
