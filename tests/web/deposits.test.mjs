// web/lib/deposits.js (web/CONTRACT.md, «Вклады»): паритет формул с core/analytics/deposits.py
// (эталон tests/fixtures/deposits_reference.json, генератор tests/web/make_deposits_reference.py),
// filterDeposits, TERM_BUCKETS, enrichDeposits, loadDeposits на фейковом fetch. Сеть не нужна.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as D from '../../web/lib/deposits.js';
import { FIXTURES, response, routeFetch } from './_helpers.mjs';

const REF = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'deposits_reference.json'), 'utf8'));
const near = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≠ ${b}`);

describe('формулы ≡ Python', () => {
  test('CAP_PER_YEAR совпадает с Python', () => {
    assert.deepEqual({ ...D.CAP_PER_YEAR }, REF.cap_per_year);
  });
  for (const c of REF.cases) {
    test(`${c.rate} / ${c.term_days} дн. / ${c.capitalization}`, () => {
      near(D.growthFactor(c.rate, c.term_days, c.capitalization), c.growth);
      near(D.effectiveRateSimple(c.rate, c.term_days, c.capitalization), c.eff_simple);
      near(D.effectiveRateApy(c.rate, c.term_days, c.capitalization), c.eff_apy);
      near(D.depositIncome(c.amount, c.rate, c.term_days, c.capitalization), c.income, 1e-10);
    });
  }
  test('пример методики: 181 день, 16 %, ежемесячно, 500 000 ₽', () => {
    assert.equal(Math.round(D.effectiveRateSimple(0.16, 181, 'monthly') * 10000) / 100, 16.54);
    assert.equal(Math.round(D.effectiveRateApy(0.16, 181, 'monthly') * 10000) / 100, 17.23);
    assert.equal(Math.round(D.depositIncome(500000, 0.16, 181, 'monthly')), 41004);
  });
  test('срок ≤ 0, неизвестная капитализация, нечисловая ставка — NaN (не исключение)', () => {
    assert.ok(Number.isNaN(D.growthFactor(0.1, 0, 'none')));
    assert.ok(Number.isNaN(D.growthFactor(0.1, -30, 'monthly')));
    assert.ok(Number.isNaN(D.growthFactor(0.1, 91, 'weekly')));
    assert.ok(Number.isNaN(D.growthFactor(0.1, 91, undefined)));
    assert.ok(Number.isNaN(D.growthFactor('x', 91, 'none')));
    assert.ok(Number.isNaN(D.effectiveRateApy(0.1, 0, 'none')));
    // «toString» — свойство прототипа, а не капитализация
    assert.ok(Number.isNaN(D.growthFactor(0.1, 91, 'toString')));
  });
});

describe('enrichDeposits', () => {
  test('добавляет eff_simple/eff_apy, не меняет исход, мусор отбрасывает', () => {
    const rows = [
      { id: 'a', rate: 0.16, term_days: 181, capitalization: 'monthly' },
      { id: 'b', rate: 0.16, term_days: 181, capitalization: 'none' },
      { id: 'c', rate: null, term_days: 181, capitalization: 'none' },
      { id: 'd', rate: 0.1, term_days: 91, capitalization: '???' },
      null, 5,
    ];
    const copy = structuredClone(rows);
    const out = D.enrichDeposits(rows);
    assert.deepEqual(rows, copy);
    assert.deepEqual(out.map((r) => r.id), ['a', 'b', 'c', 'd']);
    near(out[0].eff_simple, REF.cases[0].eff_simple);
    near(out[0].eff_apy, REF.cases[0].eff_apy);
    near(out[1].eff_simple, 0.16);
    assert.equal(out[3].eff_simple, null);
    assert.equal(out[3].eff_apy, null);
    assert.deepEqual(D.enrichDeposits(undefined), []);
  });
});

// ---------------------------------------------------------------- filterDeposits
const R = (id, extra = {}) => ({
  id, bank: 'Банк', name: 'Вклад', term_days: 181, rate: 0.15, rate_min: null,
  amount_min: null, amount_max: null, capitalization: 'none', payout: 'end',
  replenish: null, withdraw: null, early_close: null, online: null, new_clients_only: null,
  conditions: [], sources: [{ id: 'banki', url: 'https://www.banki.ru/', rate: 0.15 }], rate_mismatch: false, ...extra,
});
const ids = (rows) => rows.map((r) => r.id);

describe('filterDeposits', () => {
  test('сумма: границы amount_min/amount_max включительно, null — без границы', () => {
    const rows = [
      R('min10k', { amount_min: 10000 }),
      R('max500k', { amount_max: 500000 }),
      R('range', { amount_min: 50000, amount_max: 100000 }),
      R('open'),
    ];
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 10000 })), ['min10k', 'max500k', 'open']);
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 9999.99 })), ['max500k', 'open']);
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 50000 })), ['min10k', 'max500k', 'range', 'open']);
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 100000 })), ['min10k', 'max500k', 'range', 'open']);
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 100001 })), ['min10k', 'max500k', 'open']);
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 500000 })), ['min10k', 'max500k', 'open']);
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 500001 })), ['min10k', 'open']);
    // пустая/нечисловая сумма — без фильтра
    for (const amount of [null, undefined, '', 'abc']) {
      assert.deepEqual(ids(D.filterDeposits(rows, { amount })), ids(rows), String(amount));
    }
  });

  test('срок и минимальная ставка включительно', () => {
    const rows = [R('a', { term_days: 90, rate: 0.14 }), R('b', { term_days: 91, rate: 0.15 }), R('c', { term_days: 181, rate: 0.149 })];
    assert.deepEqual(ids(D.filterDeposits(rows, { termMin: 91 })), ['b', 'c']);
    assert.deepEqual(ids(D.filterDeposits(rows, { termMax: 91 })), ['a', 'b']);
    assert.deepEqual(ids(D.filterDeposits(rows, { termMin: 91, termMax: 91 })), ['b']);
    assert.deepEqual(ids(D.filterDeposits(rows, { rateMin: 0.149 })), ['b', 'c']);
    assert.deepEqual(ids(D.filterDeposits(rows, { rateMin: 0.15 })), ['b']);
  });

  test('переключатели «да»: null и false не проходят; false/null в фильтре — без фильтра', () => {
    const rows = [R('t', { replenish: true, withdraw: true, online: true }), R('f', { replenish: false, withdraw: false, online: false }), R('n')];
    for (const k of ['replenish', 'withdraw', 'online']) {
      assert.deepEqual(ids(D.filterDeposits(rows, { [k]: true })), ['t'], k);
      assert.deepEqual(ids(D.filterDeposits(rows, { [k]: false })), ['t', 'f', 'n'], k);
      assert.deepEqual(ids(D.filterDeposits(rows, { [k]: null })), ['t', 'f', 'n'], k);
    }
  });

  test('hideNewClientsOnly скрывает только new_clients_only === true', () => {
    const rows = [R('new', { new_clients_only: true }), R('all', { new_clients_only: false }), R('unknown')];
    assert.deepEqual(ids(D.filterDeposits(rows, { hideNewClientsOnly: true })), ['all', 'unknown']);
    assert.deepEqual(ids(D.filterDeposits(rows, { hideNewClientsOnly: false })), ['new', 'all', 'unknown']);
  });

  test('капитализация, выплата, банки, источники: список; пустой список — без фильтра', () => {
    const rows = [
      R('m', { capitalization: 'monthly', payout: null, bank: 'Альфа' }),
      R('n', { payout: 'monthly', bank: 'Бета', sources: [{ id: 'sravni', url: 'https://x', rate: 0.15 }, { id: 'finuslugi', url: 'https://y', rate: 0.15 }] }),
      R('e', { bank: 'Альфа', sources: [] }),
    ];
    assert.deepEqual(ids(D.filterDeposits(rows, { capitalization: ['monthly', 'daily'] })), ['m']);
    assert.deepEqual(ids(D.filterDeposits(rows, { capitalization: [] })), ['m', 'n', 'e']);
    assert.deepEqual(ids(D.filterDeposits(rows, { payout: ['monthly'] })), ['n']);
    assert.deepEqual(ids(D.filterDeposits(rows, { banks: ['Альфа'] })), ['m', 'e']);
    assert.deepEqual(ids(D.filterDeposits(rows, { sources: ['finuslugi'] })), ['n']);
    assert.deepEqual(ids(D.filterDeposits(rows, { sources: ['banki'] })), ['m']);
    assert.deepEqual(ids(D.filterDeposits(rows, { sources: [] })), ['m', 'n', 'e']);
  });

  test('q: подстрока банка или вклада без регистра, ё = е', () => {
    const rows = [
      R('a', { bank: 'Банк ДОМ.РФ', name: 'Надёжный' }),
      R('b', { bank: 'Ёлка-банк', name: 'Старт' }),
      R('c', { bank: 'Сбербанк', name: 'Лучший %' }),
    ];
    assert.deepEqual(ids(D.filterDeposits(rows, { q: 'надежный' })), ['a']);
    assert.deepEqual(ids(D.filterDeposits(rows, { q: 'НАДЁЖ' })), ['a']);
    assert.deepEqual(ids(D.filterDeposits(rows, { q: 'елка' })), ['b']);
    assert.deepEqual(ids(D.filterDeposits(rows, { q: 'ЁЛКА' })), ['b']);
    assert.deepEqual(ids(D.filterDeposits(rows, { q: ' сбер ' })), ['c']);
    assert.deepEqual(ids(D.filterDeposits(rows, { q: '   ' })), ['a', 'b', 'c']);
    assert.deepEqual(ids(D.filterDeposits(rows, { q: 'нет такого' })), []);
  });

  test('без условий — все строки; пустой/кривой вход; исходный массив не меняется', () => {
    const rows = [R('a'), R('b'), null];
    const copy = structuredClone(rows);
    assert.deepEqual(ids(D.filterDeposits(rows)), ['a', 'b']);
    assert.deepEqual(ids(D.filterDeposits(rows, null)), ['a', 'b']);
    assert.deepEqual(D.filterDeposits([], { amount: 1 }), []);
    assert.deepEqual(D.filterDeposits(undefined, {}), []);
    assert.deepEqual(rows, copy);
  });

  test('несколько условий — И', () => {
    const rows = [
      R('ok', { term_days: 181, rate: 0.16, replenish: true, amount_min: 10000 }),
      R('rate', { term_days: 181, rate: 0.1, replenish: true, amount_min: 10000 }),
      R('amt', { term_days: 181, rate: 0.16, replenish: true, amount_min: 1000000 }),
      R('term', { term_days: 400, rate: 0.16, replenish: true, amount_min: 10000 }),
    ];
    assert.deepEqual(ids(D.filterDeposits(rows, { amount: 500000, termMin: 136, termMax: 270, rateMin: 0.15, replenish: true })), ['ok']);
  });
});

describe('TERM_BUCKETS', () => {
  test('сроки по контракту, без пропусков и наложений, последний без верхней границы', () => {
    assert.deepEqual(D.TERM_BUCKETS.map((b) => [b.key, b.min, b.max]), [
      ['1m', 1, 45], ['3m', 46, 135], ['6m', 136, 270], ['1y', 271, 450], ['2y', 451, 900], ['3y', 901, null],
    ]);
    for (let i = 1; i < D.TERM_BUCKETS.length; i++) assert.equal(D.TERM_BUCKETS[i].min, D.TERM_BUCKETS[i - 1].max + 1);
    for (const b of D.TERM_BUCKETS) assert.ok(typeof b.label === 'string' && b.label.length > 0);
  });
  test('корзина «3 года и более» (max null) в filterDeposits — без верхней границы', () => {
    const last = D.TERM_BUCKETS.at(-1);
    const rows = [R('900', { term_days: 900 }), R('901', { term_days: 901 }), R('3660', { term_days: 3660 })];
    assert.deepEqual(ids(D.filterDeposits(rows, { termMin: last.min, termMax: last.max })), ['901', '3660']);
    const first = D.TERM_BUCKETS[0];
    assert.deepEqual(ids(D.filterDeposits([R('45', { term_days: 45 }), R('46', { term_days: 46 })], { termMin: first.min, termMax: first.max })), ['45']);
  });
  test('каждый срок 1..3660 попадает ровно в одну корзину', () => {
    for (let d = 1; d <= 3660; d++) {
      const n = D.TERM_BUCKETS.filter((b) => d >= b.min && (b.max === null || d <= b.max)).length;
      assert.equal(n, 1, `срок ${d}`);
    }
  });
});

describe('подписи', () => {
  test('PAYOUT_LABELS и CAP_LABELS покрывают все значения контракта, включая semiannual', () => {
    for (const k of ['end', 'monthly', 'quarterly', 'semiannual', 'annual']) assert.ok(D.PAYOUT_LABELS[k], k);
    assert.equal(D.PAYOUT_LABELS.semiannual, 'Раз в полгода');
    for (const k of Object.keys(D.CAP_PER_YEAR)) assert.ok(D.CAP_LABELS[k], k);
    assert.ok(D.EARLY_CLOSE_LABELS.rate_kept && D.EARLY_CLOSE_LABELS.reduced);
  });
});

describe('COLUMNS_DEPOSITS', () => {
  test('ключи уникальны, типы из контракта, есть ставки и доход', () => {
    const keys = D.COLUMNS_DEPOSITS.map((c) => c.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const c of D.COLUMNS_DEPOSITS) {
      assert.ok(['text', 'pct', 'rub', 'days', 'bool'].includes(c.type), `${c.key}: ${c.type}`);
      assert.ok(c.label && c.group, c.key);
    }
    for (const k of ['bank', 'name', 'term_days', 'rate', 'eff_simple', 'eff_apy', 'income', 'total', 'capitalization', 'amount_min', 'sources']) {
      assert.ok(keys.includes(k), k);
    }
  });
});

// ---------------------------------------------------------------- DEMO_DEPOSITS и loadDeposits
const FIELDS = ['id', 'bank', 'bank_inn', 'bank_logo', 'name', 'term_days', 'rate', 'rate_min', 'amount_min', 'amount_max',
  'capitalization', 'payout', 'replenish', 'withdraw', 'early_close', 'online', 'new_clients_only', 'conditions', 'sources', 'rate_mismatch', 'via'];

describe('DEMO_DEPOSITS', () => {
  test('записи по контракту, id уникальны, все корзины сроков представлены', () => {
    assert.ok(D.DEMO_DEPOSITS.length >= 5);
    const seen = new Set();
    for (const r of D.DEMO_DEPOSITS) {
      assert.deepEqual(Object.keys(r).sort(), [...FIELDS].sort(), r.id);
      assert.ok(!seen.has(r.id), `дубль id ${r.id}`);
      seen.add(r.id);
      assert.ok(Object.hasOwn(D.CAP_PER_YEAR, r.capitalization), r.id);
      assert.ok(r.rate > 0 && r.rate < 0.6, r.id);
      assert.ok(Number.isInteger(r.term_days) && r.term_days > 0, r.id);
      assert.ok(r.sources.length >= 1 && r.sources.every((s) => ['sravni', 'banki', 'finuslugi'].includes(s.id) && s.url.startsWith('https://')), r.id);
      if (r.rate_min !== null) assert.ok(r.rate_min <= r.rate, r.id);
    }
    for (const b of D.TERM_BUCKETS) {
      assert.ok(D.DEMO_DEPOSITS.some((r) => r.term_days >= b.min && (b.max === null || r.term_days <= b.max)), b.key);
    }
    // via: null у прямых строк; ровно одна строка «…-181-finuslugi» — тот же вклад через Финуслуги, рядом прямая
    assert.ok(D.DEMO_DEPOSITS.every((r) => r.via === null || r.via === 'finuslugi'));
    const suffixed = D.DEMO_DEPOSITS.filter((r) => r.id.endsWith('-finuslugi'));
    assert.equal(suffixed.length, 1);
    const [f] = suffixed;
    assert.match(f.id, /-181-finuslugi$/);
    assert.equal(f.via, 'finuslugi');
    assert.deepEqual(f.sources.map((s) => s.id), ['finuslugi']);
    const direct = D.DEMO_DEPOSITS.find((r) => r.id === f.id.replace(/-finuslugi$/, ''));
    assert.ok(direct && direct.via === null && direct.bank === f.bank && direct.name === f.name && direct.term_days === f.term_days);
    assert.ok(!direct.sources.some((s) => s.id === 'finuslugi'));
    for (const r of D.DEMO_DEPOSITS.filter((x) => x.via === 'finuslugi')) {
      assert.ok(r.sources.every((s) => s.id === 'finuslugi'), r.id);
    }
  });
});

const PAYLOAD = {
  updated: '2026-11-30T06:00:00+03:00', region: 'Москва',
  sources: [{ id: 'banki', name: 'Банки.ру', url: 'https://www.banki.ru/products/deposits/', ok: true, count: 2, updated: '2026-11-30T06:00:00+03:00', error: null }],
  data: [R('x', { rate: 0.16, term_days: 181, capitalization: 'monthly' }), R('y', { rate: 0.16, term_days: 181 })],
};

// компактный формат (format 2): одна строка; повреждения — индексы за границами
const PACKED = {
  format: 2, updated: '2026-11-30T06:00:00+03:00', region: 'Москва',
  sources: [{ id: 'banki', name: 'Банки.ру', url: 'https://www.banki.ru/products/deposits/', ok: true, count: 1, updated: null, error: null }],
  banks: [{ name: 'Банк А', inn: null, logo: 'img/banks/bank-a.svg' }],
  strings: ['Старт', '/products/deposits/deposit/1/', 'Для новых клиентов'],
  fields: ['id', 'bank', 'name', 'term_days', 'rate', 'rate_min', 'amount_min', 'amount_max', 'capitalization', 'payout',
    'replenish', 'withdraw', 'early_close', 'online', 'new_clients_only', 'conditions', 'sources', 'rate_mismatch'],
  rows: [[null, 0, 0, 91, 0.15, null, 10000, null, 'none', 'end', 1, 0, null, 1, null, [2], [[0, 1, 0.15]], 0]],
};
const withRow = (i, v) => { const p = structuredClone(PACKED); p.rows[0][i] = v; return p; };

describe('unpackDeposits', () => {
  test('компактная строка разворачивается в объект контракта', () => {
    const d = D.unpackDeposits(PACKED);
    assert.deepEqual(d.data, [{
      id: 'bank-a-start-91', bank: 'Банк А', bank_inn: null, bank_logo: 'img/banks/bank-a.svg', name: 'Старт', term_days: 91,
      rate: 0.15, rate_min: null, amount_min: 10000, amount_max: null, capitalization: 'none', payout: 'end',
      replenish: true, withdraw: false, early_close: null, online: true, new_clients_only: null,
      conditions: ['Для новых клиентов'],
      sources: [{ id: 'banki', url: 'https://www.banki.ru/products/deposits/deposit/1/', rate: 0.15 }], rate_mismatch: false,
      via: null,                                   // формат 2 без колонки via -> null
    }]);
  });
  test('индексы за границами (вкл. отрицательные) — Error', () => {
    const bad = [withRow(1, 999), withRow(1, -1), withRow(2, -1), withRow(2, 3), withRow(15, [-1]), withRow(16, [[5, 1, 0.1]]),
      withRow(16, [[0, 99, 0.1]]), withRow(16, [[-1, 1, 0.1]]), withRow(1, true), withRow(1, '0'), withRow(16, ['x'])];
    for (const p of bad) assert.throws(() => D.unpackDeposits(p), /deposits\.json/, JSON.stringify(p.rows[0]));
  });
  test('колонка via: значение переносится; без колонки — null', () => {
    const p = structuredClone(PACKED);
    p.fields = [...p.fields, 'via'];
    p.rows[0] = [...p.rows[0], 'finuslugi'];
    assert.equal(D.unpackDeposits(p).data[0].via, 'finuslugi');
    assert.equal(D.unpackDeposits(PACKED).data[0].via, null);
  });
  test('старый формат — как есть; не объект — null', () => {
    const old = { data: [] };
    assert.equal(D.unpackDeposits(old), old);
    assert.equal(D.unpackDeposits(null), null);
  });
});

describe('loadDeposits', () => {
  test('компактный файл развёрнут, eff_* посчитаны', async () => {
    const res = await D.loadDeposits('packed/', { fetchImpl: routeFetch(() => PACKED) });
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].id, 'bank-a-start-91');
    near(res.data[0].eff_simple, 0.15);
  });
  test('повреждённый компактный файл — data: [] и error; в демо — встроенный набор', async () => {
    const res = await D.loadDeposits('broken/', { fetchImpl: routeFetch(() => withRow(1, 999)) });
    assert.deepEqual(res.data, []);
    assert.match(res.error, /deposits\.json/);
    const demo = await D.loadDeposits('broken-demo/', { fetchImpl: routeFetch(() => withRow(16, [[-1, 1, 0.1]])), demo: true });
    assert.equal(demo.demo, true);
    assert.equal(demo.data.length, D.DEMO_DEPOSITS.length);
  });

  test('файл есть: updated/region/sources как в файле, eff_* добавлены', async () => {
    const f = routeFetch((url) => (url === 'data/deposits.json' ? PAYLOAD : undefined));
    const res = await D.loadDeposits('data', { fetchImpl: f });
    assert.deepEqual(f.calls, ['data/deposits.json']);
    assert.equal(res.updated, PAYLOAD.updated);
    assert.equal(res.region, 'Москва');
    assert.deepEqual(res.sources, PAYLOAD.sources);
    assert.equal(res.demo, undefined);
    assert.equal(res.error, undefined);
    assert.deepEqual(res.data.map((r) => r.id), ['x', 'y']);
    near(res.data[0].eff_simple, REF.cases[0].eff_simple);
    near(res.data[1].eff_apy, REF.cases[1].eff_apy);
  });

  test('файла нет и не демо: пустые данные и error, без исключения', async () => {
    const f = routeFetch(() => undefined);
    const res = await D.loadDeposits('nope/', { fetchImpl: f });
    assert.deepEqual(res.data, []);
    assert.deepEqual(res.sources, []);
    assert.equal(res.updated, null);
    assert.ok(typeof res.error === 'string' && res.error.length > 0);
    assert.ok(f.calls.every((u) => u === 'nope/deposits.json'));
  });

  test('файла нет и демо: встроенный набор, счётчики источников, eff_* посчитаны', async () => {
    const f = routeFetch(() => undefined);
    const res = await D.loadDeposits('demo-none/', { fetchImpl: f, demo: true });
    assert.equal(res.demo, true);
    assert.equal(res.data.length, D.DEMO_DEPOSITS.length);
    for (const r of res.data) {
      assert.ok(Number.isFinite(r.eff_simple) && Number.isFinite(r.eff_apy), r.id);
      near(r.eff_simple, D.effectiveRateSimple(r.rate, r.term_days, r.capitalization));
    }
    assert.deepEqual(res.sources.map((s) => s.id), ['sravni', 'banki', 'finuslugi']);
    for (const s of res.sources) {
      assert.equal(s.count, D.DEMO_DEPOSITS.filter((r) => r.sources.some((x) => x.id === s.id)).length, s.id);
      assert.ok(s.count > 0, s.id);
      assert.ok(s.url.startsWith('https://'), s.id);
    }
    // ровно один источник «не обновился» — показать пометку на странице
    const stale = res.sources.filter((s) => s.ok === false);
    assert.equal(stale.length, 1);
    assert.ok(stale[0].error);
    assert.ok(res.data.every((r, i) => r.id === D.DEMO_DEPOSITS[i].id));
  });

  test('файл есть, но формат неверный — как отсутствие файла', async () => {
    const f = routeFetch(() => ({ updated: 'x', data: 'not a list' }));
    const res = await D.loadDeposits('bad/', { fetchImpl: f });
    assert.deepEqual(res.data, []);
    assert.match(res.error, /формат/);
    const d = await D.loadDeposits('bad2/', { fetchImpl: routeFetch(() => ({ data: 'x' })), demo: true });
    assert.equal(d.demo, true);
  });

  test('сетевая ошибка (fetch бросает) — пустые данные и error', async () => {
    const f = routeFetch(() => new Error('offline'));
    const res = await D.loadDeposits('err/', { fetchImpl: f });
    assert.deepEqual(res.data, []);
    assert.match(res.error, /offline|недоступен/);
  });

  test('реальный public/data/deposits.json грузится и считается без NaN', async () => {
    const p = path.join(FIXTURES, '..', '..', 'public', 'data', 'deposits.json');
    if (!fs.existsSync(p)) return;
    const body = fs.readFileSync(p, 'utf8');
    const res = await D.loadDeposits('pub/', { fetchImpl: async () => response(body) });
    assert.ok(res.data.length > 0);
    // компактный формат развёрнут: ключи строк по контракту, id уникальны, логотипы — локальные пути
    assert.equal(JSON.parse(body).format, 2);
    assert.equal(new Set(res.data.map((r) => r.id)).size, res.data.length);
    for (const r of res.data) {
      assert.deepEqual(Object.keys(r).slice(0, 21), FIELDS, r.id);
      assert.ok(r.bank_logo === null || /^img\/banks\/[a-z0-9-]+\.(svg|png|jpg|webp)$/.test(r.bank_logo), r.bank_logo);
      assert.ok(r.sources.every((s) => s.url.startsWith('https://')), r.id);
    }
    for (const r of res.data) {
      assert.ok(Number.isFinite(r.eff_simple) && Number.isFinite(r.eff_apy), r.id);
      // m·T < 1 (срок короче периода капитализации) — по контракту степень без округления, eff_simple чуть ниже r
      assert.ok(r.eff_simple > 0 && r.eff_apy > 0, r.id);
      // срок < года: APY ≥ эфф. за срок; > года: APY ≤ (неравенство Бернулли)
      if (r.term_days < 365) assert.ok(r.eff_apy >= r.eff_simple - 1e-12, r.id);
      if (r.term_days > 365) assert.ok(r.eff_apy <= r.eff_simple + 1e-12, r.id);
    }
  });
});
