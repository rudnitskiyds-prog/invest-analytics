// Раздел «Индексы и индикаторы»: дневное изменение, остановленный ряд, ставки в п. п., «с начала года», фонды.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDynamics, loadFundsByIndex, loadRows } from '../../web/lib/indices-catalog.js';
import { classShares } from '../../web/lib/strategies.js';

const blk = (columns, data) => ({ columns, data });
const MD = ['SECID', 'BOARDID', 'CURRENTVALUE', 'LASTVALUE', 'LASTCHANGE', 'LASTCHANGEPRC', 'PREV_DAY_CLOSE_CHANGEPRC', 'TRADEDATE'];
const board = {
  securities: blk(['SECID', 'BOARDID', 'NAME', 'SHORTNAME'], ['IMOEX', 'IRDIVTR', 'MOEXTL', 'RUSFAR'].map((k) => [k, 'SNDX', k, k])),
  marketdata: blk(MD, [
    ['IMOEX', 'SNDX', 2248.89, 2271.86, -22.97, -1.01, -1.02, '2026-12-07'],
    ['IRDIVTR', 'SNDX', 135.6, 0, 0, 0, -1.12, '2026-12-07'],
    ['MOEXTL', 'SNDX', 1494.66, 1506.63, -11.97, -0.79, null, '2026-03-19'],
    ['RUSFAR', 'SNDX', 13.75, 13.83, -0.08, -0.58, -0.58, '2026-12-07']]),
};
const history = (rows) => ({ history: blk(['TRADEDATE', 'CLOSE'], rows), 'history.cursor': blk(['INDEX', 'TOTAL', 'PAGESIZE'], [[0, rows.length, 100]]) });
const fake = (routes) => async (url) => {
  const hit = Object.entries(routes).find(([k]) => url.includes(k));
  return { ok: Boolean(hit), status: hit ? 200 : 404, json: async () => hit[1], text: async () => '' };
};

test('дневное изменение: табло, индекс без внутридневных значений, остановленный и ставка', async () => {
  const fetchImpl = fake({ 'markets/index/securities.json': board, '/candles.json': { candles: blk(['begin', 'close'], [['2026-12-04 10:00:00', 1], ['2026-12-07 10:00:00', 2]]) } });
  const rows = await loadRows(['IMOEX', 'IRDIVTR', 'MOEXTL', 'RUSFAR'], { fetchImpl, withMembers: false });
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.ok(Math.abs(by.IMOEX.change + 0.0101) < 1e-12);
  assert.ok(Math.abs(by.IRDIVTR.change + 0.0112) < 1e-12);
  assert.equal(by.MOEXTL.change, null);
  assert.equal(by.MOEXTL.stale, true);
  assert.ok(Math.abs(by.RUSFAR.change + 0.0008) < 1e-12);   // −0,08 п. п.
});

test('«с начала года» и «за год»: базы — конец прошлого года и дата годом раньше; у ставки — разность', async () => {
  const rows = [['2025-12-05', 100], ['2025-12-30', 120], ['2026-06-01', 90], ['2026-12-07', 150]];
  const d = await loadDynamics('IMOEX', { fetchImpl: fake({ '/history/': history(rows) }) });
  assert.ok(Math.abs(d.ytd - 0.25) < 1e-12);
  assert.ok(Math.abs(d.year - 0.5) < 1e-12);
  const r = await loadDynamics('RUSFAR', { fetchImpl: fake({ '/history/': history([['2025-12-30', 16], ['2026-12-07', 13.75]]) }) });
  assert.ok(Math.abs(r.ytd + 0.0225) < 1e-12);
});

test('фонды: пустой тикер у индекса не отменяет фонды индекса полной доходности', async () => {
  const funds = await loadFundsByIndex({ base: '', fetchImpl: fake({ 'fund_benchmarks.json': [{ index_code: 'IMOEX', ticker: null }, { index_code: 'MCFTR', ticker: 'SBMX', name: 'x' }], 'indices.json': { items: [] } }) });
  assert.deepEqual(funds('IMOEX').map((f) => f.secid), ['SBMX']);
});

test('доли по классам активов', () => {
  assert.deepEqual(classShares({ RGBITR: 0.25, 'RUGBITR5+': 0.25, MCFTR: 0.5 }).map((p) => [p.slug, p.w]), [['eq', 0.5], ['gov', 0.5]]);
});
