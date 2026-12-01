// Полная цена облигаций в истории «Моего портфеля» (web/CONTRACT.md, «Полная цена облигаций в истории»):
// quotes.priceHistoryRubFull, couponDue в loadMarket, отсутствие «провала» и «скачка» TWR. Мок ISS и ЦБ, сети нет.
// Тикеры у каждого теста свои: getCached в data.js кэширует ответы по URL.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import * as Q from '../../web/lib/quotes.js';
import * as A from '../../web/lib/portfolio-analytics.js';
import { close, routeFetch } from './_helpers.mjs';

const EPS = 1e-9;
const blk = (columns, data) => ({ columns, data });
const cbrXml = (recs) => '<?xml version="1.0" encoding="windows-1251"?><ValCurs ID="X">' +
  recs.map(([d, nom, val]) => `<Record Date="${d}" Id="X"><Nominal>${nom}</Nominal><Value>${val}</Value></Record>`).join('') + '</ValCurs>';
const HCOLS = ['TRADEDATE', 'BOARDID', 'CLOSE', 'LEGALCLOSEPRICE', 'ACCINT', 'FACEVALUE', 'FACEUNIT', 'CURRENCYID'];

/**
 * Мок ISS: sec — {SECID: {board, market, desc, history: [[...HCOLS]], candles: [[date, close]], quote: {...}, coupons, amort}}.
 * pageSize — размер страницы истории (курсор history.cursor). rates — {R01235: [[ДД.ММ.ГГГГ, nominal, value]]}.
 */
function iss(sec, { rates = {}, pageSize = 100 } = {}) {
  return routeFetch((url) => {
    const u = new URL(url), p = decodeURIComponent(u.pathname);
    if (u.hostname === 'www.cbr.ru') return cbrXml(rates[u.searchParams.get('VAL_NM_RQ')] || []);
    let m = /\/history\/engines\/stock\/markets\/bonds\/securities\/([^/]+)\.json$/.exec(p);
    if (m && sec[m[1]]) {
      const all = sec[m[1]].history || [];
      const start = Number(u.searchParams.get('start') || 0);
      return { history: blk(HCOLS, all.slice(start, start + pageSize)), 'history.cursor': blk(['INDEX', 'TOTAL', 'PAGESIZE'], [[start, all.length, pageSize]]) };
    }
    m = /\/securities\/([^/]+)\/candles\.json$/.exec(p);
    if (m && sec[m[1]]) {
      const start = Number(u.searchParams.get('start') || 0);
      return { candles: blk(['begin', 'close'], start ? [] : (sec[m[1]].candles || []).map(([d, c]) => [`${d} 00:00:00`, c])) };
    }
    m = /\/statistics\/engines\/stock\/markets\/bonds\/bondization\/([^/]+)\.json$/.exec(p);
    if (m && sec[m[1]]) {
      const s = sec[m[1]];
      const start = Number(u.searchParams.get('start') || 0);
      const cps = start ? [] : (s.coupons || []).map(([d, v]) => [m[1], d, v, v, 7]);
      const am = start ? [] : (s.amort || []).map(([d, v]) => [m[1], d, v, v]);
      return { coupons: blk(['secid', 'coupondate', 'value', 'value_rub', 'valueprc'], cps), 'coupons.cursor': blk(['INDEX', 'TOTAL', 'PAGESIZE'], [[start, cps.length, 100]]),
        amortizations: blk(['secid', 'amortdate', 'value', 'value_rub'], am), 'amortizations.cursor': blk(['INDEX', 'TOTAL', 'PAGESIZE'], [[start, am.length, 100]]),
        offers: blk(['secid', 'offerdate', 'offertype'], []) };
    }
    m = /\/boards\/([A-Z]+)\/securities\.json$/.exec(p);
    if (m) {
      const want = (u.searchParams.get('securities') || '').split(',');
      const rows = Object.entries(sec).filter(([k, s]) => s.board === m[1] && want.includes(k) && s.quote);
      return { securities: blk(['SECID', 'SHORTNAME', 'FACEVALUE', 'ACCRUEDINT', 'PREVPRICE', 'FACEUNIT', 'CURRENCYID', 'LOTSIZE'],
        rows.map(([k, s]) => [k, k, s.quote.face ?? 1000, s.quote.acc, s.quote.prev, s.quote.faceunit ?? 'SUR', 'SUR', 1])),
      marketdata: blk(['SECID', 'LAST'], rows.map(([k, s]) => [k, s.quote.last ?? null])) };
    }
    m = /\/securities\/([^/]+)\.json$/.exec(p);
    if (m && sec[m[1]]) {
      const s = sec[m[1]];
      return { boards: blk(['secid', 'boardid', 'market', 'engine', 'is_primary'], [[m[1], s.board, s.market, 'stock', 1]]),
        description: blk(['name', 'title', 'value'], Object.entries({ SECID: m[1], NAME: `Облигация ${m[1]}`, SHORTNAME: m[1], ...s.desc }).map(([k, v]) => [k, '', v])) };
    }
    return undefined;   // 404
  });
}
const BOND_DESC = { TYPE: 'exchange_bond', GROUP: 'stock_bonds', FACEVALUE: '1000', FACEUNIT: 'SUR' };

describe('priceHistoryRubFull: облигации', () => {
  const sec = {
    FB1: { board: 'TQCB', market: 'bonds', desc: BOND_DESC, history: [
      ['2024-03-01', 'TQCB', 99, 98.5, 10, 1000, 'SUR', 'SUR'],
      ['2024-03-01', 'TQIR', 50, 50, 1, 1000, 'SUR', 'SUR'],         // другой режим в ту же дату — игнорируется
      ['2024-03-04', 'TQCB', null, 98, 11, 1000, 'SUR', 'SUR'],      // сделок нет — LEGALCLOSEPRICE
      ['2024-03-05', 'TQIR', 97, 97, 12, 1000, 'SUR', 'SUR'],        // основного режима нет — берётся другой
      ['2024-03-06', 'TQCB', null, null, 13, 1000, 'SUR', 'SUR'],    // ни сделок, ни LEGALCLOSE — последняя цена
      ['2024-03-11', 'TQCB', 100, 100, 0.5, 500, 'SUR', 'SUR'],      // номинал на дату после амортизации
    ], candles: [['2024-03-01', 99], ['2024-03-04', 98], ['2024-03-11', 100]] },
  };
  const coupons = { FB1: [{ date: '2024-03-07' }, { date: '2024-03-11' }, { date: '2024-06-01' }] };
  test('формула, основной режим, LEGALCLOSEPRICE, ffill цены, НКД 0 в дату купона без строки, номинал на дату; пагинация', async () => {
    const f = iss(sec, { pageSize: 2 });
    const fr = await Q.priceHistoryRubFull(['FB1'], '2024-03-01', '2024-03-12', { fetchImpl: f, coupons });
    assert.deepEqual(fr.dates, ['2024-03-01', '2024-03-04', '2024-03-05', '2024-03-06', '2024-03-07', '2024-03-11']);
    const exp = [99 * 10 + 10, 98 * 10 + 11, 97 * 10 + 12, 97 * 10 + 13, 97 * 10 + 0, 100 * 5 + 0.5];
    fr.cols.FB1.forEach((v, i) => close(v, exp[i], EPS, fr.dates[i]));
    assert.ok(!f.calls.some((u) => /candles/.test(u)), 'свечи облигации не запрашиваются');
    const hist = f.calls.filter((u) => /\/history\//.test(u));
    assert.equal(hist.length, 3, 'три страницы по 2 строки');
    assert.match(hist[0], /history\.columns=TRADEDATE%2CBOARDID%2CCLOSE%2CLEGALCLOSEPRICE%2CACCINT%2CFACEVALUE%2CFACEUNIT%2CCURRENCYID/);
  });
  test('без coupons точки на дату купона нет (ffill переносит старый НКД — поэтому loadMarket передаёт купоны)', async () => {
    const s2 = { FB2: { ...sec.FB1 } };
    const fr = await Q.priceHistoryRubFull(['FB2'], '2024-03-01', '2024-03-12', { fetchImpl: iss(s2) });
    assert.ok(!fr.dates.includes('2024-03-07'));
  });
  test('priceHistoryRub на тех же данных не изменился: свечи, % × номинал описания / 100, без НКД и без истории торгов', async () => {
    const s3 = { FB3: { ...sec.FB1 } };
    const f = iss(s3);
    const fr = await Q.priceHistoryRub(['FB3'], '2024-03-01', '2024-03-12', { fetchImpl: f });
    assert.deepEqual(fr.dates, ['2024-03-01', '2024-03-04', '2024-03-11']);
    assert.deepEqual(fr.cols.FB3, [990, 980, 1000]);
    assert.ok(!f.calls.some((u) => /\/history\//.test(u)));
  });
  test('валютные облигации: номинал × курс ЦБ на дату, НКД × курс валюты расчётов', async () => {
    const s4 = {
      FUSD: { board: 'TQOD', market: 'bonds', desc: { ...BOND_DESC, FACEUNIT: 'USD' }, history: [
        ['2024-11-25', 'TQOD', 99, 99, 10, 1000, 'USD', 'SUR'],
        ['2024-11-26', 'TQOD', 99.5, 99.5, 11, 1000, 'USD', 'SUR'],
        ['2024-11-27', 'TQOD', 100, 100, 1.5, 1000, 'USD', 'USD']] },          // расчёты в долларах — НКД по курсу
      FCNY: { board: 'TQCB', market: 'bonds', desc: { ...BOND_DESC, FACEUNIT: 'CNY' }, history: [['2024-11-26', 'TQCB', 100, 100, 5, 1000, 'CNY', 'CNY']] },
    };
    const rates = { R01235: [['25.11.2024', '1', '90,0'], ['27.11.2024', '1', '92,0']], R01375: [['22.11.2024', '10', '130,0']] };
    const fr = await Q.priceHistoryRubFull(['FUSD', 'FCNY'], '2024-11-25', '2024-11-27', { fetchImpl: iss(s4, { rates }) });
    assert.deepEqual(fr.dates, ['2024-11-25', '2024-11-26', '2024-11-27']);
    const usd = [99 * 10 * 90 + 10, 99.5 * 10 * 90 + 11, 100 * 10 * 92 + 1.5 * 92];
    fr.cols.FUSD.forEach((v, i) => close(v, usd[i], EPS, `FUSD ${fr.dates[i]}`));
    close(fr.cols.FCNY[1], 100 * 10 * 13 + 5 * 13, EPS, 'FCNY');
    assert.ok(Number.isNaN(fr.cols.FCNY[0]), 'до первой цены — NaN');
  });
  test('акции — как priceHistoryRub', async () => {
    const s5 = { FSH: { board: 'TQBR', market: 'shares', desc: { TYPE: 'common_share', GROUP: 'stock_shares' }, candles: [['2024-03-01', 270], ['2024-03-04', 271]] } };
    const f = iss(s5);
    const full = await Q.priceHistoryRubFull(['FSH'], '2024-03-01', '2024-03-04', { fetchImpl: f });
    const old = await Q.priceHistoryRub(['FSH'], '2024-03-01', '2024-03-04', { fetchImpl: f });
    assert.deepEqual(full, old); assert.deepEqual(full.cols.FSH, [270, 271]);
  });
});

describe('loadMarket: couponDue и изменение за день', () => {
  const mkSec = (id) => ({ [id]: { board: 'TQCB', market: 'bonds', desc: BOND_DESC,
    history: [['2024-03-05', 'TQCB', 99, 99, 20, 1000, 'SUR', 'SUR'], ['2024-03-06', 'TQCB', 99.5, 99.5, 21, 1000, 'SUR', 'SUR'], ['2024-03-07', 'TQCB', 99.4, 99.4, 22, 1000, 'SUR', 'SUR']],
    coupons: [['2024-03-08', 35], ['2024-09-06', 35]], amort: [['2030-03-08', 1000]],
    quote: { prev: 99.4, last: 99.6, acc: 0 } } });            // накануне купона ISS даёт ACCRUEDINT = 0 (T+1)
  const book = (id) => A.makeBook({ portfolios: [{ id: 1, name: 'P' }], transactions: [
    { id: 1, portfolio_id: 1, date: '2024-03-05', type: 'DEPOSIT', amount: 10000 },
    { id: 2, portfolio_id: 1, date: '2024-03-05', type: 'BUY', secid: id, qty: 1, price: 1010, amount: 1010 }] });
  test('купон в следующий рабочий день: его сумма добавляется к цене; dayChange = цена − прошлое закрытие (с НКД)', async () => {
    const m = await A.loadMarket(book('CD1'), { base: './nowhere/', fetchImpl: iss(mkSec('CD1')), today: '2024-03-07', benchmarks: [] });
    const q = m.quotes.CD1;
    assert.equal(q.couponDue, 35);
    close(q.price, 99.6 * 10 + 0 + 35, EPS, 'цена = чистая + НКД(0) + купон');
    close(q.change, q.price - (99.5 * 10 + 21), EPS, 'с прошлого закрытия 06.03 (история — до 07.03 = сегодня)');
    close(m.prices.cols.CD1[m.prices.dates.indexOf('2024-03-06')], 995 + 21, EPS, 'история — с НКД');
  });
  test('в другие дни couponDue нет', async () => {
    const s = mkSec('CD2');
    s.CD2.quote = { prev: 99, last: 99.5, acc: 21 };
    s.CD2.history = s.CD2.history.slice(0, 2);
    const m = await A.loadMarket(book('CD2'), { base: './nowhere/', fetchImpl: iss(s), today: '2024-03-06', benchmarks: [] });
    assert.equal(m.quotes.CD2.couponDue, null);
    close(m.quotes.CD2.price, 995 + 21, EPS, 'цена = чистая + НКД');
    close(m.quotes.CD2.change, (995 + 21) - (990 + 20), EPS, 'изменение включает рост НКД');
  });
  test('пятница перед купоном в понедельник — купон добавляется', async () => {
    const s = mkSec('CD3');
    s.CD3.coupons = [['2024-03-11', 35]];
    s.CD3.history = [['2024-03-07', 'TQCB', 99.4, 99.4, 22, 1000, 'SUR', 'SUR'], ['2024-03-08', 'TQCB', 99.4, 99.4, 23, 1000, 'SUR', 'SUR']];
    const m = await A.loadMarket(book('CD3'), { base: './nowhere/', fetchImpl: iss(s), today: '2024-03-08', benchmarks: [] });
    assert.equal(m.quotes.CD3.couponDue, 35);
  });
});

describe('TWR с полной ценой облигаций (синтетический market)', () => {
  // Покупка по полной цене 1010 (100 % + НКД 10); НКД растёт до 1020; 01.04 купон 30 ₽ (НКД обнуляется → 1000); 30.04 — 1010.
  const st = { version: 2, portfolios: [{ id: 1, name: 'P', goals: {} }], assets: [], valuations: [], transactions: [
    { id: 1, portfolio_id: 1, date: '2024-03-01', type: 'DEPOSIT', amount: 1010 },
    { id: 2, portfolio_id: 1, date: '2024-03-01', type: 'BUY', secid: 'BB', qty: 1, price: 1010, amount: 1010 },
    { id: 3, portfolio_id: 1, date: '2024-04-01', type: 'COUPON', secid: 'BB', amount: 30 }] };
  const m = { today: '2024-04-30', quotes: { BB: { price: 1010, change: 0 } }, meta: { BB: { class: 'bond' } }, bench: {},
    prices: { dates: ['2024-03-01', '2024-03-15', '2024-03-29', '2024-04-01', '2024-04-15', '2024-04-30'], cols: { BB: [1010, 1015, 1020, 1000, 1005, 1010] } } };
  test('нет провала в месяц покупки и скачка на купоне; итог TWR = реальная доходность', () => {
    const book = A.makeBook(st);
    const r = A.monthlyReturns(book, m);
    const [mar, apr] = r.years[0].months.slice(2, 4);
    close(mar, 1020 / 1010 - 1, EPS, 'март: только рост НКД');
    close(apr, (1010 + 30) / 1020 - 1, EPS, 'апрель: купон компенсирует обнуление НКД');
    const o = A.overview(book, m);
    close((1 + mar) * (1 + apr) - 1, o.value / o.netIn - 1, EPS, 'произведение месяцев = (1010 + 30) / 1010 − 1');
    const d = A.dynamics(book, m, { period: 'ALL' });
    const daily = d.portfolio.map((x, i) => (i ? (1 + x) / (1 + d.portfolio[i - 1]) - 1 : 0));
    assert.ok(daily.every((x) => Math.abs(x) < 0.02), `дневные изменения без скачков: ${daily.map((x) => x.toFixed(4))}`);
  });
});
