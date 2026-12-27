// Японские свечи для графика цены: агрегация дневных OHLC, изменения за свечу и часовые свечи ISS (web/CONTRACT.md).

import { ISS_BASE, block, candleBoardRanges, fetchBoards, fixCandles, getCached, qs, todayIso } from './data.js';

const PERIOD_KEY = { D: (d) => d, W: (d) => Math.floor((Date.parse(d) / 864e5 + 3) / 7), M: (d) => d.slice(0, 7) };

/**
 * Свеча ещё формируется? tf: 'h' | 'd' | 'w' | 'm', date — как в k.dates (МСК). Время ISS отстаёт на 15 минут.
 */
export function isOpenCandle(date, tf, now = Date.now()) {
  const msk = new Date(now + 3 * 36e5 - 15 * 6e4).toISOString().replace('T', ' ');
  if (tf === 'h') return date.slice(0, 13) >= msk.slice(0, 13);
  const key = PERIOD_KEY[tf.toUpperCase()];
  return key(date.slice(0, 10)) >= key(msk.slice(0, 10));
}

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
  const keyOf = PERIOD_KEY[step];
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

/**
 * Изменение за свечу i: цена — к закрытию предыдущей (base 'prev'), у первой — к своему открытию ('open');
 * volumePct — объём к предыдущей свече (NaN, если сравнивать не с чем). Проценты — долями.
 */
export function candleChange(k, i) {
  const base = i > 0 ? 'prev' : 'open';
  const ref = i > 0 ? k.close[i - 1] : k.open[i];
  const change = k.close[i] - ref;
  const pv = i > 0 ? k.volume[i - 1] : NaN;
  return { base, change, pct: ref > 0 ? change / ref : NaN, volumePct: pv > 0 && Number.isFinite(k.volume[i]) ? k.volume[i] / pv - 1 : NaN };
}

/**
 * В свечах ISS цены скорректированы на сплиты, а объём — нет: у свечей раньше даты сплита объём × after/before.
 * splits — из fetchSplits (symbol.js); dates — дни или «день час». Применять до агрегации в неделю и месяц.
 */
export function adjustVolume(x, splits) {
  if (!splits.length) return x;
  const volume = x.volume.map((v, i) => splits.reduce((a, s) => (x.dates[i].slice(0, 10) < s.date ? (a * s.after) / s.before : a), v));
  return { ...x, volume };
}

async function securityBoards(secid, fetchImpl) {
  const boards = await fetchBoards(secid, { fetchImpl });
  if (!boards.length) throw new Error(`Инструмент ${secid} не найден на ISS`);
  return { boards, prim: boards.find((b) => Number(b.is_primary) === 1) || boards[0] };
}

const marketPath = (prim, board, secid) => `${ISS_BASE}/engines/${prim.engine}/markets/${prim.market}` +
  `${prim.market === 'index' ? '' : `/boards/${board}`}/securities/${encodeURIComponent(secid)}`;

/** Есть ли у бумаги часовые свечи (candleborders основного режима). Не удалось узнать — считаем, что есть. */
export async function hasHourly(secid, { fetchImpl } = {}) {
  try {
    const { prim } = await securityBoards(secid, fetchImpl);
    const data = await getCached(`${marketPath(prim, prim.boardid, secid)}/candleborders.json?iss.meta=off`, fetchImpl, 'json', 1);
    return !data?.borders || block(data, 'borders').some((r) => Number(r.interval) === 60);
  } catch {
    return true;
  }
}

/**
 * Часовые свечи от новых к старым. Каждый more() берёт одну страницу ISS (interval=60, iss.reverse, 500 строк):
 * основной режим, затем прежние (как fetchOHLC). Свечи ISS уже скорректированы на сплиты.
 * → {candles: {from, dates, open, high, low, close, volume}, done}; dates — «ГГГГ-ММ-ДД ЧЧ:ММ» по Москве.
 * Ошибка не сдвигает позицию: следующий more() повторит тот же запрос.
 */
export function hourlyLoader(secid, { fetchImpl, till = todayIso() } = {}) {
  const rows = new Map();
  let segments = null, prim = null, start = 0, pending = null;
  const result = () => {
    const dates = [...rows.keys()].sort();
    const col = (j) => dates.map((d) => rows.get(d)[j]);
    return { candles: { from: dates, dates, open: col(0), high: col(1), low: col(2), close: col(3), volume: col(4) }, done: !segments.length };
  };
  async function step() {
    if (!segments) {
      const s = await securityBoards(secid, fetchImpl);
      prim = s.prim;
      segments = prim.market === 'index' ? [{ board: prim.boardid, till }]
        : candleBoardRanges(s.boards, prim, '1990-01-01', till).reverse();
    }
    let added = 0;
    while (!added && segments.length) {
      const sg = segments[0];
      const page = block(await getCached(`${marketPath(prim, sg.board, secid)}/candles.json?` +
        qs({ 'iss.meta': 'off', interval: 60, 'iss.reverse': 'true', till: sg.till, start }), fetchImpl), 'candles');
      for (const r of fixCandles(secid, page)) {
        const key = String(r.begin).slice(0, 16);
        const c = Number(r.close);
        if (!(c > 0) || rows.has(key)) continue;   // пересечение режимов: остаётся более новый
        const or = (v) => (Number(v) > 0 ? Number(v) : c);
        rows.set(key, [or(r.open), or(r.high), or(r.low), c, r.volume == null ? NaN : Number(r.volume)]);
        added++;
      }
      // неполная страница или ничего нового — режим кончился (защита от бесконечного цикла)
      if (page.length < 500 || !added) { segments.shift(); start = 0; } else start += page.length;
    }
    return result();
  }
  return { more: () => (pending ??= step().finally(() => { pending = null; })) };
}
