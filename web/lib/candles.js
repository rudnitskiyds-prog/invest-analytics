// Японские свечи для графика цены: выбор шага по длине периода и агрегация дневных OHLC.

/** 'D' — до ~6 месяцев, 'W' — до ~3 лет, иначе 'M'. */
export function candleStep(first, last) {
  const days = (Date.parse(last) - Date.parse(first)) / 864e5;
  return days <= 190 ? 'D' : days <= 1100 ? 'W' : 'M';
}

/**
 * Дневные OHLC → свечи шага 'D' | 'W' (с понедельника) | 'M'. open — первого дня, high — max, low — min,
 * close — последнего, volume — сумма (NaN, если объёма нет). Дни без любой из четырёх цен пропускаются.
 * dates — последний торговый день свечи, from — первый.
 */
export function aggregateCandles(x, step) {
  const out = { from: [], dates: [], open: [], high: [], low: [], close: [], volume: [] };
  const keyOf = { D: (d) => d, W: (d) => Math.floor((Date.parse(d) / 864e5 + 3) / 7), M: (d) => d.slice(0, 7) }[step];
  let key = null;
  x.dates.forEach((d, i) => {
    const o = x.open[i], h = x.high[i], l = x.low[i], c = x.close[i];
    if (![o, h, l, c].every(Number.isFinite)) return;
    const v = Number.isFinite(x.volume?.[i]) ? x.volume[i] : NaN;
    const k = keyOf(d);
    if (k !== key) {
      key = k;
      for (const [name, val] of Object.entries({ from: d, dates: d, open: o, high: h, low: l, close: c, volume: v })) out[name].push(val);
      return;
    }
    const n = out.dates.length - 1;
    out.dates[n] = d;
    out.high[n] = Math.max(out.high[n], h);
    out.low[n] = Math.min(out.low[n], l);
    out.close[n] = c;
    if (!Number.isNaN(v)) out.volume[n] = Number.isNaN(out.volume[n]) ? v : out.volume[n] + v;
  });
  return out;
}
