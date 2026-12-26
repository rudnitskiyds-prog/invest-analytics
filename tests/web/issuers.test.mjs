// Эмитенты (web/lib/issuers.js): периоды и LTM, таблица, текущие мультипликаторы, скринер «Эмитенты», поиск.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { issuerPeriods, issuerTable, issuerStandalone, currentMetrics, loadIssuersScreener, findIssuer, loadIssuers } from '../../web/lib/issuers.js';
import { response } from './_helpers.mjs';

function fakeFetch(files) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const body = files[url.split('/').pop()];
    return body === undefined ? response('not found', { status: 404 }) : response(body);
  };
  f.calls = calls;
  return f;
}

const flows = (revenue, ni) => ({ revenue, operating_profit: revenue / 5, net_income_total: ni, net_income_parent: ni,
  net_income_parent_continuing: ni, lease_payments: 0, cfo: ni, capex: 0, depreciation: 0, dividends_paid: 0 });
const bal = { total_assets: 2000, total_liabilities: 1000, equity_total: 1000, equity_parent: 1000, cash: 100, debt: 300,
  lease: 50, shares_mln: 10 };
const per = (period, end, months, values, status = 'ok') => ({ period, end, months, status, issues: status === 'ok' ? [] : ['x'], values });

// AAA: полный набор → LTM на 30.06.2026 = 1000 + 600 − 500 = 1100 выручки, 100 + 70 − 50 = 120 прибыли
const AAA = { inn: '1111111111', name: 'ПАО «А»', ticker: 'AAA', tickers: ['AAA', 'AAAP'], sector: 'telecom',
  last_price: 150, prices: { '2025-12-31': 100, '2026-06-30': 120 },
  periods: [per('2024', '2024-12-31', 12, { ...flows(900, 90), ...bal }), per('2025-H1', '2025-06-30', 6, flows(500, 50)),
    per('2025', '2025-12-31', 12, { ...flows(1000, 100), ...bal }), per('2026-H1', '2026-06-30', 6, { ...flows(600, 70), ...bal })] };
// BBB: H1 прошлого года на проверке → LTM нет; текущие — по 2025
const BBB = { inn: '2222222222', name: 'ПАО «Б»', ticker: 'BBB', tickers: ['BBB'], sector: null, last_price: 50, prices: {},
  periods: [per('2025-H1', '2025-06-30', 6, flows(200, 10), 'review'), per('2025', '2025-12-31', 12, { ...flows(400, 40), ...bal }),
    per('2026-H1', '2026-06-30', 6, { ...flows(250, 20), ...bal })] };
// CCC: единственный год на проверке → нет текущих, нигде в скринере
const CCC = { inn: '3333333333', name: 'ПАО «В»', ticker: 'CCC', tickers: ['CCC'], last_price: 10, prices: {},
  periods: [per('2025', '2025-12-31', 12, { ...flows(100, 10), ...bal }, 'review')] };
const FILE = { updated: '2026-12-10', source: 'ГИР БО ФНС', issuers: { [AAA.inn]: AAA, [BBB.inn]: BBB, [CCC.inn]: CCC } };
const SHARES = { data: [{ ticker: 'AAA', logo: 'a.png', logo_color: '#111' }] };

describe('issuerPeriods', () => {
  test('подписи, цены на конец периода, LTM только при ok-данных N−1', () => {
    const ps = issuerPeriods(AAA);
    assert.deepEqual(ps.map((p) => [p.key, p.label, p.annual]), [
      ['2024', '2024', true], ['2025-H1', '1 пол. 2025', false], ['2025', '2025', true],
      ['2026-H1', '1 пол. 2026', false], ['2026-H1-LTM', '12 мес. до 30.06.2026', true]]);
    const l = ps.at(-1);
    assert.equal(l.values.revenue, 1100);
    assert.equal(l.values.net_income_parent_continuing, 120);
    assert.equal(l.values.total_assets, 2000);
    assert.equal(l.values.eps_basic, null);
    assert.equal(l.price, 120);
    assert.equal(ps[0].price, null, 'нет цены на дату — null');
    assert.ok(!issuerPeriods(BBB).some((p) => p.key.endsWith('LTM')), 'H1 N−1 на проверке — LTM нет');
    assert.ok(!issuerPeriods({ ...AAA, periods: AAA.periods.filter((p) => p.period !== '2025') }).some((p) => p.key.endsWith('LTM')),
      'нет года N−1 — LTM нет');
    assert.deepEqual(issuerPeriods(null), []);
  });

  test('подписи 9 мес. и 1 кв.', () => {
    const ps = issuerPeriods({ periods: [per('2025-9M', '2025-09-30', 9, { revenue: 1 }), per('2026-Q1', '2026-03-31', 3, { revenue: 1 })] });
    assert.deepEqual(ps.map((p) => p.label), ['9 мес. 2025', '1 кв. 2026']);
  });
});

describe('issuerStandalone: отдельные кварталы и полугодия', () => {
  const year = (over = {}) => ({ periods: [per('2024-Q1', '2024-03-31', 3, { ...flows(100, 10), ...bal, ...over.q1 }),
    per('2024-H1', '2024-06-30', 6, { ...flows(250, 30), ...bal, cash: 50, ...over.h1 }, over.h1st),
    per('2024-9M', '2024-09-30', 9, { ...flows(450, 25), ...bal }), per('2024', '2024-12-31', 12, { ...flows(700, 60), ...bal, eps_basic: 6, ...over.fy })] });
  const pick = (x, f) => Object.fromEntries(issuerStandalone(x).map((r) => [r.key, r.values[f]]));

  test('разность накопленных сумм; баланс — на конец; сумма кварталов = год', () => {
    const rev = pick(year(), 'revenue');
    assert.deepEqual(rev, { '2024-Q1': 100, '2024-Q2': 150, '2024-H1': 250, '2024-Q3': 200, '2024-Q4': 250, '2024-H2': 450 });
    assert.equal(rev['2024-Q1'] + rev['2024-Q2'] + rev['2024-Q3'] + rev['2024-Q4'], 700);
    assert.equal(pick(year(), 'net_income_total')['2024-Q3'], -5, 'квартальный убыток остаётся');
    const q2 = issuerStandalone(year()).find((r) => r.key === '2024-Q2');
    assert.equal(q2.label, '2 кв. 2024');
    assert.equal(q2.values.cash, 50);
    assert.equal(q2.metrics.pe, null, 'мультипликаторы квартала не считаем');
    assert.equal(issuerStandalone(year()).find((r) => r.key === '2024-Q4').values.eps_basic, null);
  });

  test('часть бизнеса продана: год минус пересчитанное полугодие, LTM так же; без пересчёта прибыль от продолжающейся — null', () => {
    const v = (rev, parent, cont) => ({ ...flows(rev, parent), ...bal, net_income_parent: parent, net_income_parent_continuing: cont });
    const mk = (restated) => ({ periods: [{ ...per('2025-H1', '2025-06-30', 6, v(3600, 280, 280)), restated },
      per('2025', '2025-12-31', 12, v(3800, -1000, 90)), per('2026-H1', '2026-06-30', 6, v(2000, 430, 430))] });
    const h2 = (x) => issuerStandalone(x).find((r) => r.key === '2025-H2').values;
    const l = (x) => issuerPeriods(x).find((r) => r.key === '2026-H1-LTM').values;
    const x = mk({ revenue: 1900, net_income_parent_continuing: 85 });
    assert.equal(h2(x).revenue, 1900);
    assert.equal(h2(x).net_income_parent_continuing, 5);
    assert.equal(l(x).revenue, 3900);
    assert.equal(l(x).net_income_parent_continuing, 435);
    assert.equal(issuerStandalone(x).find((r) => r.key === '2025-H1').values.revenue, 3600, 'само полугодие — как в отчёте');
    assert.equal(h2(mk()).net_income_parent_continuing, null);
    assert.equal(l(mk()).net_income_parent_continuing, null);
  });

  test('restated полугодия действует и в разности «9 мес. − полугодие»: null в нём — квартал этой суммы не показывает', () => {
    const q3 = (restated) => { const x = year(); x.periods.find((p) => p.period === '2024-H1').restated = restated; return issuerStandalone(x).find((r) => r.key === '2024-Q3').values; };
    assert.equal(q3({ cfo: null }).cfo, null);
    assert.equal(q3({ cfo: 1 }).cfo, year().periods.find((p) => p.period === '2024-9M').values.cfo - 1);
  });

  test('note периода виден в таблице и в разности: пояснения обоих отчётов, без повторов', () => {
    const x = year();
    x.periods[1].note = 'А'; x.periods[2].note = 'Б';
    const n = Object.fromEntries(issuerStandalone(x).map((r) => [r.key, r.note]));
    assert.deepEqual(n, { '2024-Q1': null, '2024-Q2': 'А', '2024-H1': 'А', '2024-Q3': 'Б. А', '2024-Q4': 'Б', '2024-H2': 'А' });
    assert.equal(issuerTable(x).find((r) => r.key === '2024-H1').note, 'А');
  });

  test('нет или на проверке один из отчётов — разности нет; пересчитанный год не даёт отрицательных статей', () => {
    assert.deepEqual(Object.keys(pick(year({ h1st: 'review' }), 'revenue')), ['2024-Q1', '2024-Q4']);
    assert.equal(pick(year({ fy: { capex: 1 }, h1: { capex: 5 } }), 'capex')['2024-H2'], null);
    assert.ok(!('2024-H2' in pick(year({ fy: { revenue: 200 } }), 'revenue')), 'выручка года меньше полугодия — периода нет');
    assert.equal(pick(year({ q1: { cfo: null } }), 'cfo')['2024-Q2'], null);
    assert.deepEqual(issuerStandalone(null), []);
  });
});

describe('issuerTable и currentMetrics', () => {
  test('пустой период не вытесняет последний отчёт', () => {
    const x = { ...BBB, periods: [...BBB.periods.slice(1, 2), per('2026-H1', '2026-06-30', 6, { revenue: null, lease_payments: 0, shares_derived: false })] };
    assert.deepEqual(issuerPeriods(x).map((p) => p.key), ['2025']);
    assert.equal(currentMetrics(x).period, '2025');
  });

  test('нет числа акций — последнее раскрытое с датой в подписи; возраст отчёта не помечается', () => {
    const x = { ...BBB, last_date: '2026-12-25', periods: [per('2024', '2024-12-31', 12, { ...flows(300, 30), ...bal }),
      per('2025', '2025-12-31', 12, { ...flows(400, 40), ...bal, shares_mln: null })] };
    const c = currentMetrics(x);
    assert.equal(c.metrics.market_cap, 500);
    assert.equal(c.label, '2025 · акции на 31.12.2024');
    assert.equal(c.shares_end, '2024-12-31');
    const old = currentMetrics({ ...x, periods: x.periods.slice(0, 1) });
    assert.equal(old.label, '2024');
  });

  test('торгуются только префы — мультипликаторов от цены нет, рентабельность есть', () => {
    const x = { ...AAA, pref_only: true };
    const c = currentMetrics(x);
    assert.equal(c.metrics.market_cap, null);
    assert.equal(c.metrics.pe, null);
    assert.ok(c.metrics.roe > 0);
    assert.ok(issuerTable(x).every((r) => r.metrics.market_cap === null));
  });

  test('неполный период — без мультипликаторов, маржи есть', () => {
    const t = issuerTable(AAA);
    const h1 = t.find((r) => r.key === '2026-H1');
    assert.equal(h1.metrics.pe, null);
    assert.equal(h1.metrics.roe, null);
    assert.ok(Math.abs(h1.metrics.operating_margin - 0.2) < 1e-12);
    assert.equal(h1.metrics.net_debt, 200);
    const y = t.find((r) => r.key === '2025');
    assert.equal(y.metrics.pe, 10, 'капитализация / прибыль');
  });

  test('текущие — последний annual ok по последней цене', () => {
    const c = currentMetrics(AAA);
    assert.equal(c.period, '2026-H1-LTM');
    assert.equal(c.label, '12 мес. до 30.06.2026');
    assert.equal(c.metrics.pe, 12.5, '150 / (120 / 10)');
    assert.equal(currentMetrics(BBB).period, '2025');
    assert.equal(currentMetrics(CCC), null);
    assert.equal(currentMetrics({ ...AAA, last_price: null }), null);
  });
});

describe('loadIssuersScreener и findIssuer', () => {
  test('текущие: строки и список периодов', async () => {
    const d = await loadIssuersScreener(null, { base: '/data', fetchImpl: fakeFetch({ 'issuers.json': FILE, 'tinvest_shares.json': SHARES }) });
    assert.equal(d.updated, '2026-12-10');
    assert.deepEqual(d.periods.map((p) => p.key), [null, '2026-H1-LTM', '2025', '2024']);
    assert.deepEqual(d.rows.map((r) => r.ticker), ['AAA', 'BBB']);
    const a = d.rows[0];
    assert.equal(a.period_label, '12 мес. до 30.06.2026');
    assert.equal(a.pe, 12.5);
    assert.equal(a.revenue, 1100);
    assert.equal(a.lease, 50);
    assert.equal(a.logo, 'a.png');
    assert.equal(a.sector, 'Телеком', 'код сектора — по-русски');
    assert.ok(d.columns.some((c) => c.key === 'ev_ebitda'));
  });

  test('выбранный период: цена на конец периода; эмитент без него не попадает', async () => {
    const f = fakeFetch({ 'issuers.json': FILE });
    const d = await loadIssuersScreener('2024', { base: '/data', fetchImpl: f });
    assert.deepEqual(d.rows.map((r) => r.ticker), ['AAA']);
    assert.equal(d.rows[0].pe, null, 'нет цены на 31.12.2024');
    const y = await loadIssuersScreener('2025', { base: '/data', fetchImpl: f });
    assert.deepEqual(y.rows.map((r) => r.ticker), ['AAA', 'BBB'], 'CCC — 2025 на проверке');
    assert.equal(y.rows[0].pe, 10);
    assert.equal(y.rows[0].logo, null, 'нет tinvest_shares — без логотипа');
  });

  test('нет issuers.json — пусто', async () => {
    const d = await loadIssuersScreener(null, { base: '/none', fetchImpl: fakeFetch({}) });
    assert.deepEqual(d.rows, []);
    assert.deepEqual(d.periods, [{ key: null, label: 'Текущие' }]);
  });

  test('findIssuer: ИНН, любой тикер, регистр', async () => {
    const { issuers } = await loadIssuers({ base: '/data', fetchImpl: fakeFetch({ 'issuers.json': FILE }) });
    assert.equal(findIssuer(issuers, '2222222222').ticker, 'BBB');
    assert.equal(findIssuer(issuers, 'aaap').ticker, 'AAA');
    assert.equal(findIssuer(issuers, ' AAA ').inn, '1111111111');
    assert.equal(findIssuer(issuers, 'ZZZ'), null);
    assert.equal(findIssuer(issuers, ''), null);
  });
});

describe('нестандартный финансовый год (Диасофт, год до 31 марта)', () => {
  test('подписи по дате конца; LTM строится по общей схеме', () => {
    const D = { inn: '9', name: 'ПАО «Д»', ticker: 'DDD', prices: {},
      periods: [per('2026', '2026-03-31', 12, { ...flows(1000, 100), ...bal }), per('2026-H1', '2025-09-30', 6, flows(400, 40)),
        per('2027-H1', '2026-09-30', 6, { ...flows(500, 70), ...bal })] };
    const ps = issuerPeriods(D);
    assert.deepEqual(ps.map((p) => p.label), ['2026 (до 31.03)', '6 мес. до 30.09.2025', '6 мес. до 30.09.2026', '12 мес. до 30.09.2026']);
    assert.equal(ps.at(-1).values.revenue, 1100);
    assert.equal(issuerPeriods(AAA)[0].label, '2024');   // обычный календарный год — без пометки
  });
});
