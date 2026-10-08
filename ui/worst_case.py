"""Только для демо (break-ui): «худшие» реалистичные бумаги, подменяются на границе данных.

Включается параметром ?data=<случай> и только при IP_OFFLINE=1. В прод не попадает.
"""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pandas as pd

CASES = {
    "demo": "Демо",
    "worst": "Худший случай",
    "new": "Новое размещение",
    "flat": "Фонд денежного рынка",
    "empty": "Без истории",
}


def _days(n: int, end: str | None = None) -> pd.DatetimeIndex:
    return pd.bdate_range(end=end or pd.Timestamp.today().normalize(), periods=n)


def _walk(n: int, start: float, vol: float, drift: float = 0.0, seed: int = 7) -> np.ndarray:
    r = np.random.default_rng(seed).normal(drift, vol, n)
    return start * np.exp(np.cumsum(r))


# ТГК-1: реальное длинное наименование, цена около 1 копейки (TGKA ~0,0104 ₽)
_TGKA = pd.Series(_walk(1250, 0.0118, 0.022, -0.0001), index=_days(1250), name="TGKA")
# IPO три недели назад: 14 торговых дней
_NEW = pd.Series(_walk(14, 1750.0, 0.03, 0.002, seed=3), index=_days(14), name="DOMRF")
# Фонд ликвидности: почти прямая линия, волатильность ~0
_LQDT = pd.Series(1.25 * np.exp(np.arange(1250) * 0.00058), index=_days(1250), name="LQDT")

_INFO = {
    "worst": ("TGKA", {"secid": "TGKA", "name": "Публичное акционерное общество «Территориальная генерирующая "
                                             "компания № 1»", "isin": "RU000A0JNUD0", "market": "shares",
                       "board": "TQBR", "type": "depositary_receipt"}, _TGKA),
    "new": ("DOMRF", {"secid": "DOMRF", "name": "ДОМ.РФ ао", "isin": None, "market": "shares", "board": "TQBR",
                      "type": "common_share"}, _NEW),
    "flat": ("LQDT", {"secid": "LQDT", "name": "Ликвидность", "isin": "RU000A1014L8", "market": "shares",
                      "board": "TQTF", "type": "exchange_ppif"}, _LQDT),
    "empty": ("RU000A0ZYDS7", {"secid": "RU000A0ZYDS7", "name": "Роснефть 002Р-05", "isin": "RU000A0ZYDS7",
                               "market": "bonds", "board": "TQCB", "type": "exchange_bond"},
              pd.Series(dtype=float, index=pd.DatetimeIndex([]))),
}


def apply(case: str, iss, load_series, universe):
    """Возвращает (secid по умолчанию, iss, load_series, universe) с подменой для выбранного случая."""
    if case not in _INFO:
        return None, iss, load_series, universe
    secid, info, px = _INFO[case]

    def fake_load(key, start, end=None, total_return=False):
        if key == secid:
            return px[px.index >= pd.Timestamp(start)]
        return load_series(key, start, end, total_return)

    fake_iss = SimpleNamespace(resolve=lambda s: info, search=iss.search, kbd_rate=getattr(iss, "kbd_rate", None),
                               dividends=lambda s: pd.DataFrame(), coupons=lambda s: pd.DataFrame())
    return secid, fake_iss, fake_load, SimpleNamespace(CATALOG={})
