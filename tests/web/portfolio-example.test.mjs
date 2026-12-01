// EXAMPLE_STATE (web/lib/portfolio-example.js): валидность по store.normalize, состав, даты, деньги, тикеры, названия.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as L from '../../web/lib/ledger.js';
import * as A from '../../web/lib/portfolio-analytics.js';
import { EXAMPLE_STATE } from '../../web/lib/portfolio-example.js';
import { normalize } from '../../web/js/portfolio-store.js';
import { ROOT } from './_helpers.mjs';

const ex = EXAMPLE_STATE;
const today = new Date().toISOString().slice(0, 10);
const readData = (name) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', name), 'utf8')); } catch { return null; } };

describe('EXAMPLE_STATE', () => {
  test('реэкспорт из portfolio-analytics и заморозка', () => {
    assert.equal(A.EXAMPLE_STATE, ex);
    assert.ok(Object.isFrozen(ex) && Object.isFrozen(ex.transactions) && Object.isFrozen(ex.transactions[0]));
  });
  test('валиден по store.normalize и не меняется им (версия 2)', () => {
    const n = normalize(JSON.parse(JSON.stringify(ex)));
    assert.equal(n.version, 2);
    assert.equal(n.transactions.length, ex.transactions.length);
    assert.equal(n.assets.length, ex.assets.length); assert.equal(n.valuations.length, ex.valuations.length);
    assert.ok(n.nextId > Math.max(...[...ex.portfolios, ...ex.assets, ...ex.valuations, ...ex.transactions].map((x) => x.id)));
    assert.deepEqual(n.portfolios.map((p) => [p.name, p.kind]), ex.portfolios.map((p) => [p.name, p.kind]));
  });
  test('3 портфеля: брокерский, ИИС, пенсия и подушка; нерыночные активы — НПФ, вклад, недвижимость', () => {
    assert.equal(ex.portfolios.length, 3);
    assert.deepEqual(ex.portfolios.map((p) => p.kind), ['broker', 'iis', 'npf']);
    assert.deepEqual(new Set(ex.assets.map((a) => a.class)), new Set(['npf', 'deposit', 'real_estate']));
    const pens = ex.portfolios[2].id;
    assert.ok(ex.assets.every((a) => a.portfolio_id === pens));
    for (const a of ex.assets) assert.ok(ex.valuations.some((v) => v.asset_id === a.id), `у «${a.name}» есть оценки`);
    assert.ok(ex.transactions.some((t) => t.type === 'INCOME'), 'есть прочие доходы (аренда, проценты)');
  });
  test('цели: 100 000 ₽/мес в сумме, 15 % годовых', () => {
    const o = A.overview(A.makeBook(JSON.parse(JSON.stringify(ex)), null), { today });
    assert.equal(o.goals.income.target, 100000);
    assert.ok(Math.abs(o.goals.return.target - 0.15) < 1e-12);
  });
  test('даты операций и оценок: не раньше 2024 г. и не позже сегодняшнего дня', () => {
    for (const t of [...ex.transactions, ...ex.valuations]) {
      assert.ok(t.date >= '2024-01-01', `${t.id}: ${t.date} раньше 2024`);
      assert.ok(t.date <= today, `${t.id}: ${t.date} в будущем (сегодня ${today})`);
      assert.ok(L.parseDate(t.date) === t.date, `${t.id}: дата ${t.date}`);
    }
  });
  test('деньги в каждом портфеле на конец каждого дня не отрицательные; синтетических пополнений нет', () => {
    for (const p of ex.portfolios) {
      const rows = ex.transactions.filter((t) => t.portfolio_id === p.id).slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
      const cf = L.cashFlow(rows);
      let cash = 0;
      rows.forEach((t, i) => {
        cash += cf[i];
        if (i === rows.length - 1 || rows[i + 1].date !== t.date) assert.ok(cash > -0.5, `«${p.name}» ${t.date}: деньги ${cash.toFixed(2)}`);
      });
    }
    const o = A.overview(A.makeBook(JSON.parse(JSON.stringify(ex)), null), { today });
    assert.ok(!o.warnings.some((w) => /не хватало денег/.test(w.message)), JSON.stringify(o.warnings));
  });
  test('продажи не больше остатка; операции с активами — в своём портфеле', () => {
    const qty = new Map();
    for (const t of [...ex.transactions].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))) {
      if (!t.secid || (t.type !== 'BUY' && t.type !== 'SELL')) continue;
      const k = `${t.portfolio_id}:${t.secid}`;
      const q = (qty.get(k) || 0) + (t.type === 'BUY' ? t.qty : -t.qty);
      assert.ok(q > -1e-9, `${t.id} ${t.secid}: продано больше, чем есть`);
      qty.set(k, q);
    }
    const apf = new Map(ex.assets.map((a) => [a.id, a.portfolio_id]));
    for (const t of ex.transactions) if (t.asset_id != null) assert.equal(apf.get(t.asset_id), t.portfolio_id, `операция ${t.id}`);
  });
  test('тикеры: открытые позиции есть в каталогах сборщика, закрытые — погашены/проданы', () => {
    const tickers = new Set();
    for (const [f, k] of [['tinvest_shares.json', 'ticker'], ['tinvest_etfs.json', 'ticker'], ['rusetfs_funds.json', 'ticker'], ['screener_bonds.json', 'secid']]) {
      const j = readData(f);
      for (const r of j?.data || []) if (r[k]) tickers.add(String(r[k]).toUpperCase());
    }
    if (!tickers.size) return;   // каталогов нет (чистая копия без public/data) — проверка не применима
    const { positions } = L.positions(ex.transactions);
    const open = new Set(positions.filter((p) => p.secid && p.qty > 1e-9).map((p) => p.secid));
    for (const s of open) assert.ok(tickers.has(s), `${s} нет в каталогах public/data`);
    const all = new Set(ex.transactions.map((t) => t.secid).filter(Boolean));
    for (const s of all) assert.match(s, /^[A-Z0-9]{3,12}$/);
    for (const s of [...all].filter((x) => !open.has(x) && !tickers.has(x))) {
      assert.ok(ex.transactions.some((t) => t.secid === s && t.type === 'SELL'), `${s}: нет в каталоге и не закрыт продажей/погашением`);
    }
  });
  test('названия и примечания без реальных брокеров и банков', () => {
    const BRANDS = /т-?банк|тинькофф|сбер(банк)?\s*(инвест|онлайн|брокер)|втб|альфа|бкс|финам|(банк|фк|брокер)\s+«?открытие|газпромбанк|райффайзен|совкомбанк|россельхоз|уралсиб|freedom|фридом/i;
    const texts = [...ex.portfolios.map((p) => p.name), ...ex.assets.flatMap((a) => [a.name, a.note]), ...ex.transactions.map((t) => t.note)];
    for (const s of texts) assert.doesNotMatch(String(s), BRANDS, s);
  });
  test('аналитика на примере (без рыночных данных) — без исключений и NaN в итогах', () => {
    const book = A.makeBook(JSON.parse(JSON.stringify(ex)), null);
    const m = { today };
    const o = A.overview(book, m);
    for (const k of ['value', 'profit', 'passive12m', 'netIn']) assert.ok(Number.isFinite(o[k]), `overview.${k} = ${o[k]}`);
    assert.ok(o.passive12m > 0);
    A.holdings(book, m); A.dynamics(book, m, { period: 'ALL' }); A.monthlyReturns(book, m); A.profitBreakdown(book, m);
    const f = A.incomeForecast(book, m);
    assert.ok(Number.isFinite(f.total) && f.total > 0, 'прогноз по INCOME нерыночных активов');
    A.structure(book, m); A.transactionsView(book, {}); A.feesTaxes(book);
  });
});
