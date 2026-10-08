"""Общие элементы интерфейса: кэш загрузок, палитра, графики, форматирование."""
from __future__ import annotations

import io
import os
from typing import Optional

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import plotly.io as pio
import streamlit as st

from core.analytics import metrics as m
from core.config import DEFAULT_BENCHMARK, DEFAULT_FREQ, DEFAULT_RF
from core.data import iss, universe

# Категориальная палитра (проверена на различимость при дальтонизме, порядок фиксирован)
# Акцент + приглушённые категориальные цвета (Tufte: цвет — для выделения, не для украшения)
PALETTE = ["#1f5fbf", "#e07b39", "#3d9a6d", "#c2484d", "#6f8fa8", "#9a6fb0", "#8c7a5b", "#c9a227"]
BENCH_COLOR = "#8a8a86"      # бенчмарк — нейтральный серый, пунктир
INK, INK_2, RULE = "#18181b", "#6b6b67", "#d4d4d0"
SEQ_BLUE = ["#dde7f5", "#b9cdeb", "#8eaedc", "#5f8bca", "#3a6db4", "#1f5fbf", "#163f80"]
DIVERGING = [[0, "#c2484d"], [0.5, "#f3f3f1"], [1, "#1f5fbf"]]

# Единый шаблон Plotly: без рамок и легенды-по-умолчанию, тонкие оси, запятая в дробях
pio.templates["invest"] = go.layout.Template(layout=go.Layout(
    font=dict(family="Geist, system-ui, sans-serif", size=13, color=INK),
    paper_bgcolor="rgba(0,0,0,0)", plot_bgcolor="rgba(0,0,0,0)", separators=", ",
    colorway=PALETTE,
    xaxis=dict(showgrid=False, zeroline=False, showline=True, linewidth=1, linecolor=RULE,
               ticks="outside", ticklen=4, tickcolor=RULE, tickfont=dict(size=11, color=INK_2),
               showspikes=True, spikemode="across", spikethickness=1, spikecolor=RULE, spikedash="solid"),
    yaxis=dict(showgrid=True, gridcolor="rgba(24,24,27,.06)", zeroline=False, showline=False,
               tickfont=dict(size=11, color=INK_2), title=dict(font=dict(size=12, color=INK_2))),
    hoverlabel=dict(bgcolor="rgba(252,252,251,.95)", bordercolor=RULE,
                    font=dict(family="Geist, system-ui, sans-serif", size=12, color=INK)),
    legend=dict(font=dict(size=12, color=INK_2), bgcolor="rgba(0,0,0,0)"),
))
pio.templates.default = "plotly_white+invest"

FREQ_LABELS = {"D": "Дневные", "W": "Недельные", "M": "Месячные (как в НИР)"}


def color_map(names: list[str], benchmark: Optional[str] = None) -> dict[str, str]:
    """Цвет закрепляется за сущностью, а не за позицией в списке."""
    key = "_color_registry"
    reg = st.session_state.setdefault(key, {})
    out = {}
    for n in names:
        if benchmark and n == benchmark:
            out[n] = BENCH_COLOR
            continue
        if n not in reg:
            reg[n] = PALETTE[len(reg) % len(PALETTE)]
        out[n] = reg[n]
    return out


def page_setup(title: str, icon: str = ":material/insights:"):
    st.set_page_config(page_title=f"{title} · ИнвестАналитика", page_icon=icon, layout="wide")
    st.markdown("""<style>
      .block-container {padding-top: 2rem; max-width: 1320px}
      /* цифры одинаковой ширины — столбцы и метрики не «пляшут» */
      [data-testid="stMetricValue"], [data-testid="stDataFrame"], .js-plotly-plot {font-variant-numeric: tabular-nums}
      [data-testid="stMetric"] {border-top: 1px solid #e4e4e1; padding-top: .55rem}
      [data-testid="stMetricLabel"] p {color: #6b6b67; font-size: .82rem}
      [data-testid="stCaptionContainer"] {color: #6b6b67}
      h1 {letter-spacing: -0.02em}
      .stTabs [data-baseweb="tab"] {font-weight: 500}
      button:active {transform: translateY(1px)}
    </style>""", unsafe_allow_html=True)
    sidebar_settings()
    st.title(title)


def sidebar_settings():
    ss = st.session_state
    ss.setdefault("rf", DEFAULT_RF)
    ss.setdefault("benchmark", DEFAULT_BENCHMARK)
    ss.setdefault("freq", DEFAULT_FREQ)
    with st.sidebar:
        st.markdown("### Параметры расчёта")
        ss["rf"] = st.number_input("Безрисковая ставка, % годовых", 0.0, 40.0, float(ss["rf"] * 100), 0.01,
                                   help="В НИР: 7,86 % — 15-летняя ставка КБД Мосбиржи на 11.01.2011") / 100
        c1, c2 = st.columns(2)
        if c1.button("КБД 15 лет", help="Текущая ставка КБД Мосбиржи на 15 лет"):
            try:
                ss["rf"] = iss.kbd_rate(None, 15)
                st.rerun()
            except Exception as e:  # noqa: BLE001
                st.warning(f"КБД недоступна: {e}")
        if c2.button("Как в НИР"):
            ss["rf"] = DEFAULT_RF
            st.rerun()
        bench_opts = ["MCFTR", "IMOEX", "MEBCTR", "RGBITR", "RUONIA", "GOLD_CBR"]
        ss["benchmark"] = st.selectbox("Бенчмарк", bench_opts, bench_opts.index(ss["benchmark"])
                                       if ss["benchmark"] in bench_opts else 0)
        ss["freq"] = st.selectbox("Частота доходностей для метрик", list(FREQ_LABELS),
                                  list(FREQ_LABELS).index(ss["freq"]), format_func=FREQ_LABELS.get)
        st.caption("Данные: ISS Московской биржи (задержка 15 мин), Банк России.")
        if os.environ.get("IP_OFFLINE") == "1":
            st.info("Демо-режим: месячные ряды 2010–2025 без подключения к бирже.")
        elif universe.FALLBACK_USED:
            st.warning("Источник данных не ответил — для " + ", ".join(sorted(universe.FALLBACK_USED)) +
                       " использованы демо-ряды (месячные, по 2025 г.).")


# ------------------------------------------------------------------ cached loaders
@st.cache_data(ttl=6 * 3600, show_spinner=False)
def load_prices(keys: tuple[str, ...], start: str, end: Optional[str] = None,
                align: str = "common") -> tuple[pd.DataFrame, dict]:
    return universe.load_prices(list(keys), start, end, align=align)


@st.cache_data(ttl=6 * 3600, show_spinner=False)
def load_series(key: str, start: str, end: Optional[str] = None, total_return: bool = False) -> pd.Series:
    return universe.load_series(key, start, end, total_return)


@st.cache_data(ttl=24 * 3600, show_spinner=False)
def catalog_options() -> list[str]:
    return list(universe.CATALOG)


def asset_label(k: str) -> str:
    spec = universe.CATALOG.get(k)
    return f"{k} — {spec.name}" if spec else k


# ------------------------------------------------------------------ formatting
def fmt_pct(x, digits=1):
    if x is None or (isinstance(x, float) and np.isnan(x)):
        return "—"
    out = f"{x * 100:.{digits}f}"
    if float(out) == 0:
        out = out.lstrip("-")
    return f"{out}%".replace(".", ",")


def fmt_rub(x):
    if x is None or (isinstance(x, float) and np.isnan(x)):
        return "—"
    return f"{x:,.0f} ₽".replace(",", " ")


def to_excel(sheets: dict[str, pd.DataFrame]) -> bytes:
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        for name, df in sheets.items():
            df.to_excel(xw, sheet_name=name[:31])
    return buf.getvalue()


# ------------------------------------------------------------------ charts
def base_layout(fig: go.Figure, height: int = 420, y_title: str = "", pct_y: bool = False,
                log_y: bool = False) -> go.Figure:
    fig.update_layout(
        height=height, margin=dict(l=10, r=10, t=30, b=10),
        hovermode="x unified", legend=dict(orientation="h", yanchor="bottom", y=1.02, x=0),
        yaxis_title=y_title,
    )
    fig.update_yaxes(tickformat=".0%" if pct_y else None, type="log" if log_y else "linear")
    return fig


def direct_labels(fig: go.Figure, max_series: int = 8) -> go.Figure:
    """Tufte: подпись у последней точки линии вместо легенды; близкие подписи разводятся по вертикали."""
    lines = [t for t in fig.data if (t.mode or "").startswith("lines") and t.y is not None and len(t.y)]
    if not 1 < len(lines) <= max_series:
        return fig
    ends = []
    for t in lines:
        s = pd.Series(t.y, index=t.x).dropna()
        if not s.empty:
            ends.append([float(s.iloc[-1]), s.index[-1], t.name, t.line.color or INK])
    log = fig.layout.yaxis.type == "log"
    if not log:   # на лог-шкале разведение по линейному шагу неверно — оставляем как есть
        ys = [v for t in lines for v in t.y if v is not None and v == v]
        gap = (max(ys) - min(ys)) * 0.045
        ends.sort(key=lambda e: e[0])
        for prev, cur in zip(ends, ends[1:]):
            cur[0] = max(cur[0], prev[0] + gap)
    for y, x, name, color in ends:
        fig.add_annotation(x=x, y=y, text=name, showarrow=False, xanchor="left", xshift=6,
                           font=dict(size=12, color=color))
    xs = [x for t in lines for x in (t.x[0], t.x[-1])]
    fig.update_xaxes(range=[min(xs), max(xs)])   # range-frame: ось ровно по данным
    longest = max(len(str(e[2])) for e in ends)
    fig.update_layout(showlegend=False, margin=dict(r=min(40 + 7 * longest, 260)))
    return fig


def line_chart(df: pd.DataFrame, benchmark: Optional[str] = None, y_title: str = "",
               pct_y: bool = False, log_y: bool = False, height: int = 420,
               hover_fmt: str = ",.0f") -> go.Figure:
    colors = color_map(list(df.columns), benchmark)
    fig = go.Figure()
    for c in df.columns:
        is_b = benchmark is not None and c == benchmark
        fig.add_trace(go.Scatter(
            x=df.index, y=df[c], name=c, mode="lines",
            line=dict(width=2, color=colors[c], dash="dot" if is_b else "solid"),
            hovertemplate=f"%{{y:{'.1%' if pct_y else hover_fmt}}}<extra>{c}</extra>"))
    return direct_labels(base_layout(fig, height, y_title, pct_y, log_y))


def drawdown_chart(prices: pd.DataFrame, benchmark: Optional[str] = None, height: int = 280) -> go.Figure:
    dd = prices.apply(m.drawdown_series)
    colors = color_map(list(dd.columns), benchmark)
    fig = go.Figure()
    for c in dd.columns:
        fig.add_trace(go.Scatter(x=dd.index, y=dd[c], name=c, mode="lines",
                                 line=dict(width=1.6, color=colors[c],
                                           dash="dot" if c == benchmark else "solid"),
                                 hovertemplate=f"%{{y:.1%}}<extra>{c}</extra>"))
    return direct_labels(base_layout(fig, height, "Просадка", pct_y=True))


def annual_returns(prices: pd.DataFrame) -> pd.DataFrame:
    y = prices.resample("YE").last()
    first = prices.iloc[[0]]
    y = pd.concat([first, y])
    r = y.pct_change().dropna(how="all")
    r.index = r.index.year
    return r[~r.index.duplicated(keep="last")]


def heatmap_returns(r: pd.DataFrame, height: int = 360) -> go.Figure:
    z = r.T.values
    lim = np.nanmax(np.abs(z)) if np.isfinite(z).any() else 1
    fig = go.Figure(go.Heatmap(
        z=z, x=[str(i) for i in r.index], y=list(r.columns), colorscale=DIVERGING, zmid=0,
        zmin=-lim, zmax=lim, xgap=2, ygap=2,
        text=[[fmt_pct(v, 0) for v in row] for row in z], texttemplate="%{text}",
        hovertemplate="%{y}, %{x}: %{text}<extra></extra>", showscale=False))
    fig.update_layout(height=height, margin=dict(l=10, r=10, t=10, b=10))
    fig.update_xaxes(type="category")
    return fig


def show_metrics_table(series: dict[str, pd.Series], benchmark_series: Optional[pd.Series],
                       rf: float, freq: str, key: str = "mt") -> pd.DataFrame:
    raw = m.metrics_table(series, benchmark_series, rf, freq)
    st.dataframe(m.format_metrics_table(raw), width="stretch", height=min(38 * (len(raw) + 1), 900))
    return raw
