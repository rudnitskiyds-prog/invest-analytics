// Хранилище «Моего портфеля» (web/js/portfolio-store.js): localStorage подменён, в т.ч. недоступный и бросающий.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { loadEngine, UserError } from '../../web/js/engine.js';

await loadEngine();   // store использует engine.ledger (parseCsv, validateTx)

let n = 0;
const KEY = 'finserv.portfolio.v2';
const V1 = 'finserv.portfolio.v1';

function fakeStorage(init = {}, { failGet = false, failSet = false } = {}) {
  const data = { ...init };
  return {
    data, sets: 0,
    getItem(k) { if (failGet) throw new Error('SecurityError'); return k in data ? data[k] : null; },
    setItem(k, v) { if (failSet) throw new Error('QuotaExceededError'); this.sets++; data[k] = String(v); },
    removeItem(k) { delete data[k]; },
  };
}
/** Свежий экземпляр модуля (у него своё состояние) с заданным localStorage. */
async function fresh(storage) {
  if (storage === undefined) delete globalThis.localStorage; else globalThis.localStorage = storage;
  return (await import(`../../web/js/portfolio-store.js?t=${++n}`));
}
afterEach(() => { delete globalThis.localStorage; });

const rejects = (fn, re) => assert.throws(fn, (e) => { assert.ok(e instanceof UserError, `ожидалась UserError, получено ${e}`); assert.match(e.message, re); return true; });
const buy = { date: '2024-01-10', type: 'BUY', secid: 'sber', qty: 10, price: 250 };

describe('старт и localStorage', () => {
  test('пустое хранилище: нет портфелей, persistent, ничего не записано до первого действия', async () => {
    const ls = fakeStorage();
    const { store } = await fresh(ls);
    assert.deepEqual(store.portfolios(), []); assert.equal(store.isEmpty(), true); assert.equal(store.persistent(), true);
    assert.equal(ls.sets, 0); assert.deepEqual(ls.data, {});
  });
  test('запись под ключом finserv.portfolio.v2 и чтение новым экземпляром', async () => {
    const ls = fakeStorage();
    const a = (await fresh(ls)).store;
    const id = a.createPortfolio('Основной');
    a.addTx(id, buy);
    assert.ok(KEY in ls.data); assert.ok(!(V1 in ls.data), 'ключ v1 не создаётся');
    assert.equal(JSON.parse(ls.data[KEY]).version, 2);
    const b = (await fresh(ls)).store;
    assert.equal(b.portfolios()[0].name, 'Основной'); assert.equal(b.transactions(id)[0].secid, 'SBER');
  });
  test('localStorage недоступен (нет объекта): работает в памяти, persistent() = false', async () => {
    const { store } = await fresh(undefined);
    assert.equal(store.persistent(), false);
    const id = store.createPortfolio('P'); store.addTx(id, buy);
    assert.equal(store.transactions(id).length, 1);
  });
  test('getItem бросает: чистое состояние, persistent() = false, работа в памяти', async () => {
    const { store } = await fresh(fakeStorage({}, { failGet: true }));
    assert.equal(store.persistent(), false); assert.deepEqual(store.portfolios(), []);
    store.createPortfolio('P'); assert.equal(store.portfolios().length, 1);
  });
  test('setItem бросает (квота/приватный режим): операция проходит, persistent() = false, подписчики уведомлены', async () => {
    const ls = fakeStorage({}, { failSet: true });
    const { store } = await fresh(ls);
    let calls = 0; store.subscribe(() => calls++);
    store.createPortfolio('P');
    assert.equal(store.persistent(), false); assert.equal(store.portfolios().length, 1); assert.equal(calls, 1);
  });
  test('повреждённый JSON в хранилище: чистый старт, без исключений', async () => {
    const { store } = await fresh(fakeStorage({ [KEY]: '{не json' }));
    assert.deepEqual(store.portfolios(), []); assert.equal(store.persistent(), true);
  });
  test('в хранилище неверная версия/структура: чистый старт', async () => {
    for (const v of [{ version: 3, portfolios: [], transactions: [] }, [], { version: 1 }, { version: 2, portfolios: {}, transactions: [] }]) {
      const { store } = await fresh(fakeStorage({ [KEY]: JSON.stringify(v) }));
      assert.deepEqual(store.portfolios(), []);
    }
  });
});

describe('портфели', () => {
  test('создание: умолчания, обрезка пробелов, возрастающие id', async () => {
    const { store } = await fresh(fakeStorage());
    const a = store.createPortfolio('  Основной  '), b = store.createPortfolio('Второй', { benchmark: 'IMOEX' });
    assert.ok(b > a);
    const p = store.portfolio(a);
    assert.equal(p.name, 'Основной'); assert.equal(p.benchmark, 'MCFTR'); assert.deepEqual(p.target, {});
    assert.equal(p.rebalance, 'A'); assert.equal(p.band, 0.05); assert.equal(p.last_rebalance, null); assert.match(p.created, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(store.portfolio(b).benchmark, 'IMOEX'); assert.equal(store.portfolio(999), null);
  });
  test('название уникально без учёта регистра; пустое — ошибка', async () => {
    const { store } = await fresh(fakeStorage());
    store.createPortfolio('Мой Портфель');
    rejects(() => store.createPortfolio('мой портфель'), /уже есть/);
    rejects(() => store.createPortfolio('  МОЙ ПОРТФЕЛЬ '), /уже есть/);
    rejects(() => store.createPortfolio('   '), /Введите название/);
    rejects(() => store.createPortfolio(undefined), /Введите название/);
    assert.equal(store.portfolios().length, 1);
  });
  test('updatePortfolio: правило, цели; переименование — тот же регистр своего имени можно, чужое нельзя', async () => {
    const { store } = await fresh(fakeStorage());
    const a = store.createPortfolio('A'), b = store.createPortfolio('B');
    store.updatePortfolio(a, { rebalance: 'Q', band: 0.1, target: { SBER: 0.6 }, last_rebalance: '2024-05-01' });
    assert.deepEqual([store.portfolio(a).rebalance, store.portfolio(a).band, store.portfolio(a).target, store.portfolio(a).last_rebalance], ['Q', 0.1, { SBER: 0.6 }, '2024-05-01']);
    store.updatePortfolio(a, { name: 'A' }); store.updatePortfolio(a, { name: 'a2' });
    rejects(() => store.updatePortfolio(a, { name: 'b' }), /уже есть/);
    rejects(() => store.updatePortfolio(404, { band: 1 }), /не найден/);
    assert.equal(store.portfolio(b).name, 'B');
  });
  test('возвращаются копии: правка снаружи не меняет хранилище', async () => {
    const { store } = await fresh(fakeStorage());
    const a = store.createPortfolio('A'); store.portfolios()[0].name = 'hack'; store.portfolio(a).target.X = 1;
    assert.equal(store.portfolio(a).name, 'A'); assert.deepEqual(store.portfolio(a).target, {});
  });
  test('удаление портфеля удаляет его операции, чужие остаются', async () => {
    const { store } = await fresh(fakeStorage());
    const a = store.createPortfolio('A'), b = store.createPortfolio('B');
    store.addTx(a, buy); store.addTx(b, buy);
    store.deletePortfolio(a);
    assert.deepEqual(store.transactions(a), []); assert.equal(store.transactions(b).length, 1); assert.equal(store.portfolios().length, 1);
  });
});

describe('операции', () => {
  test('addTx: нормализация (тикер в верхнем регистре, сумма = qty × price), id, сортировка по дате и id', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P');
    const i2 = store.addTx(p, { ...buy, date: '2024-01-12' }), i1 = store.addTx(p, { ...buy, date: '2024-01-10', qty: 2, price: 5.5 });
    const i3 = store.addTx(p, { date: '2024-01-12', type: 'deposit', amount: 1000 });
    const t = store.transactions(p);
    assert.deepEqual(t.map((x) => x.id), [i1, i2, i3]);
    assert.equal(t[0].amount, 11); assert.equal(t[0].secid, 'SBER'); assert.equal(t[2].type, 'DEPOSIT'); assert.equal(t[2].secid, null);
    assert.ok(i2 < i1 && i1 < i3, 'id растут в порядке добавления');
  });
  test('валидация: тип, дата, тикер, количество, нечисла — UserError, ничего не добавляется', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P');
    rejects(() => store.addTx(p, { ...buy, type: 'GIFT' }), /неизвестный тип/);
    rejects(() => store.addTx(p, { ...buy, date: '' }), /не указана дата/);
    rejects(() => store.addTx(p, { ...buy, date: '2024-02-30' }), /некорректная дата/);
    rejects(() => store.addTx(p, { ...buy, secid: '' }), /нужен тикер/);
    rejects(() => store.addTx(p, { ...buy, qty: 0 }), /количество больше нуля/);
    rejects(() => store.addTx(p, { ...buy, qty: -1 }), /отрицательным|больше нуля/);
    rejects(() => store.addTx(p, { date: '2024-01-01', type: 'DEPOSIT' }), /не указана сумма/);
    rejects(() => store.addTx(999, buy), /Портфель не найден/);
    assert.deepEqual(store.transactions(p), []);
  });
  test('deleteTx; несуществующий id — без ошибки', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P'); const id = store.addTx(p, buy);
    store.deleteTx(12345); assert.equal(store.transactions(p).length, 1);
    store.deleteTx(id); assert.equal(store.transactions(p).length, 0);
  });
});

describe('импорт CSV', () => {
  const CSV = 'date,type,secid,qty,price,amount,fee,note\n2024-01-02,DEPOSIT,,,,100000,,\n2024-01-03,BUY,SBER,10,250,,1,первая\n';
  test('добавляет все строки, возвращает их число', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P');
    assert.equal(store.importCsv(p, CSV), 2);
    const t = store.transactions(p); assert.equal(t.length, 2); assert.equal(t[1].amount, 2500); assert.equal(t[1].note, 'первая');
  });
  test('ошибка в любой строке — не добавляется ничего (и подписчики не вызываются)', async () => {
    const ls = fakeStorage();
    const { store } = await fresh(ls);
    const p = store.createPortfolio('P'); store.addTx(p, buy);
    let calls = 0, sets = ls.sets; store.subscribe(() => calls++);
    for (const [bad, re] of [['2024-01-05,XX,A,1,1,,,', /Строка 4: неизвестный тип/], ['2024-01-05,BUY,,1,1,,,', /Строка 4: для операции BUY нужен тикер/],
      ['2024-01-05,BUY,A,abc,1,,,', /Строка 4: нечисловое значение/], ['bad,BUY,A,1,1,,,', /Строка 4: некорректная дата/]]) {
      assert.throws(() => store.importCsv(p, CSV + bad + '\n'), re);   // ошибку разбора бросает lib/ledger.js (Error с текстом по-русски)
    }
    assert.throws(() => store.importCsv(p, ''), /Файл пуст/);
    assert.equal(store.transactions(p).length, 1); assert.equal(calls, 0); assert.equal(ls.sets, sets);
  });
  test('в неизвестный портфель нельзя', async () => {
    const { store } = await fresh(fakeStorage());
    rejects(() => store.importCsv(5, CSV), /Портфель не найден/);
  });
});

describe('JSON: нормализация, режимы, подписки', () => {
  const doc = (over = {}) => ({ version: 1, nextId: 10, portfolios: [{ id: 1, name: 'Импорт', created: '2024-01-01', benchmark: 'MCFTR', target: { sber: 0.5, gazp: -1, x: 'q' }, rebalance: 'Q', band: 0.1, last_rebalance: null }],
    transactions: [{ id: 2, portfolio_id: 1, date: '2024-01-03', type: 'BUY', secid: 'sber', qty: 1, price: 100, amount: 100, fee: 0, note: '' }], ...over });
  test('normalize: структура, верхний регистр тикеров, отбрасывание плохих целей, nextId > max id', async () => {
    const { normalize } = await fresh(fakeStorage());
    const s = normalize(doc({ nextId: 1 }));
    assert.deepEqual(s.portfolios[0].target, { SBER: 0.5 }); assert.equal(s.transactions[0].secid, 'SBER');
    assert.equal(s.nextId, 3);
  });
  test('normalize: понятные ошибки', async () => {
    const { normalize } = await fresh(fakeStorage());
    const bad = (raw, re) => rejects(() => normalize(raw), re);
    bad(null, /ожидался объект/); bad([], /ожидался объект/); bad('x', /ожидался объект/);
    bad({ version: 3, portfolios: [], transactions: [] }, /версия/); bad({ portfolios: [], transactions: [] }, /не указана/);
    bad({ version: 1, portfolios: {} , transactions: [] }, /нет списков/);
    bad(doc({ portfolios: [{ id: 'a', name: 'x' }] }), /Портфель №1: неверный/);
    bad(doc({ portfolios: [{ id: 1, name: 'x' }, { id: 1, name: 'y' }], transactions: [] }), /повторяющийся id/);
    bad(doc({ portfolios: [{ id: 1, name: '  ' }], transactions: [] }), /не задано название/);
    bad(doc({ portfolios: [{ id: 1, name: 'Мой' }, { id: 2, name: 'мой' }], transactions: [] }), /встречается дважды/);
    bad(doc({ transactions: [{ id: 2, portfolio_id: 7, date: '2024-01-03', type: 'BUY' }] }), /портфеля с id 7 нет/);
    bad(doc({ transactions: [{ id: 2, portfolio_id: 1, date: '03.01.2024', type: 'BUY' }] }), /нужен формат ГГГГ-ММ-ДД/);
    bad(doc({ transactions: [{ id: 2, portfolio_id: 1, date: '2024-01-03', type: 'GIFT' }] }), /неизвестный тип «GIFT»/);
    const t = { id: 2, portfolio_id: 1, date: '2024-01-03', type: 'FEE' };
    bad(doc({ transactions: [t, t] }), /Операция №2: неверный или повторяющийся id/);
  });
  test('importJson: не JSON — понятная ошибка, состояние не меняется', async () => {
    const { store } = await fresh(fakeStorage());
    store.createPortfolio('Старый');
    rejects(() => store.importJson('это не json'), /не JSON/);
    rejects(() => store.importJson(JSON.stringify({ version: 9 })), /версия/);
    assert.deepEqual(store.portfolios().map((p) => p.name), ['Старый']);
  });
  test('replace: всё заменяется, возвращается число операций', async () => {
    const { store } = await fresh(fakeStorage());
    store.createPortfolio('Старый');
    assert.equal(store.importJson(JSON.stringify(doc()), 'replace'), 1);
    assert.deepEqual(store.portfolios().map((p) => p.name), ['Импорт']);
    assert.equal(store.transactions(1)[0].id, 2);
    assert.ok(store.createPortfolio('Новый') >= 10, 'nextId не вернулся назад');
  });
  test('merge: одноимённый портфель (без учёта регистра) получает операции, новый — новый id; id не сталкиваются', async () => {
    const { store } = await fresh(fakeStorage());
    const mine = store.createPortfolio('ИМПОРТ'); store.addTx(mine, buy);
    const other = store.createPortfolio('Другой'); store.addTx(other, buy);
    const incoming = doc({ portfolios: [doc().portfolios[0], { id: 5, name: 'Новый из файла', target: {} }],
      transactions: [...doc().transactions, { id: 6, portfolio_id: 5, date: '2024-02-01', type: 'DEPOSIT', amount: 5 }] });
    assert.equal(store.importJson(JSON.stringify(incoming), 'merge'), 2);
    const ps = store.portfolios(); assert.equal(ps.length, 3);
    assert.equal(store.transactions(mine).length, 2, 'операция влилась в существующий портфель');
    const created = ps.find((p) => p.name === 'Новый из файла');
    assert.equal(store.transactions(created.id).length, 1);
    const all = ps.flatMap((p) => store.transactions(p.id)).map((t) => t.id);
    assert.equal(new Set(all).size, all.length, 'id операций уникальны');
    assert.equal(store.transactions(other).length, 1);
  });
  test('exportJson → importJson: круг', async () => {
    const a = (await fresh(fakeStorage())).store;
    const p = a.createPortfolio('P'); a.addTx(p, buy); a.updatePortfolio(p, { target: { SBER: 1 } });
    const text = a.exportJson();
    assert.equal(JSON.parse(text).version, 2);
    const b = (await fresh(fakeStorage())).store;
    b.importJson(text);
    assert.deepEqual(b.portfolios(), a.portfolios()); assert.deepEqual(b.transactions(p), a.transactions(p));
  });
  test('subscribe: уведомляет на каждое изменение, отписка работает, при ошибке — нет', async () => {
    const { store } = await fresh(fakeStorage());
    let n1 = 0; const off = store.subscribe(() => n1++);
    const p = store.createPortfolio('P'); store.addTx(p, buy); store.updatePortfolio(p, { band: 0.2 });
    const t = store.transactions(p)[0].id; store.deleteTx(t); store.deletePortfolio(p);
    assert.equal(n1, 5);
    try { store.createPortfolio(''); } catch { /* ожидаемо */ }
    assert.equal(n1, 5);
    off(); store.createPortfolio('Q'); assert.equal(n1, 5);
  });
});

// ============================================================ схема v2 (web/CONTRACT.md, «Мой портфель v2»)
const V1_DOC = { version: 1, nextId: 5, portfolios: [{ id: 1, name: 'Старый', created: '2024-01-01', benchmark: 'IMOEX', target: { SBER: 1 }, rebalance: 'Q', band: 0.1, last_rebalance: null }],
  transactions: [{ id: 2, portfolio_id: 1, date: '2024-01-03', type: 'BUY', secid: 'SBER', qty: 1, price: 100, amount: 100, fee: 0, note: '' }] };

describe('миграция v1 → v2', () => {
  test('данные v1 читаются и мигрируют: kind broker, цели null, assets/valuations пустые', async () => {
    const ls = fakeStorage({ [V1]: JSON.stringify(V1_DOC) });
    const { store } = await fresh(ls);
    const p = store.portfolio(1);
    assert.equal(p.name, 'Старый'); assert.equal(p.kind, 'broker'); assert.equal(p.benchmark, 'IMOEX');
    assert.deepEqual(p.goals, { income_month: null, return_year: null });
    assert.deepEqual(store.assets(), []); assert.equal(store.transactions(1).length, 1);
    const st = store.state();
    assert.equal(st.version, 2); assert.deepEqual(st.valuations, []); assert.equal(st.transactions[0].asset_id, null);
    assert.equal(ls.sets, 0, 'чтение ничего не пишет');
  });
  test('первая запись идёт в v2; ключ v1 не удаляется и не перезаписывается', async () => {
    const src = JSON.stringify(V1_DOC);
    const ls = fakeStorage({ [V1]: src });
    const { store } = await fresh(ls);
    const id = store.createPortfolio('Новый');
    assert.ok(id >= 5, 'nextId продолжает счёт v1');
    assert.equal(ls.data[V1], src);
    const v2 = JSON.parse(ls.data[KEY]);
    assert.equal(v2.version, 2); assert.deepEqual(v2.portfolios.map((x) => x.name), ['Старый', 'Новый']);
    const again = (await fresh(ls)).store;   // при наличии v2 ключ v1 игнорируется
    assert.equal(again.portfolios().length, 2);
  });
  test('в ключе v1 не версия 1: чистый старт, предупреждение, исходная строка — в .bak перед первой записью', async () => {
    const bad = JSON.stringify({ version: 2, portfolios: [], transactions: [] });
    const ls = fakeStorage({ [V1]: bad });
    const { store } = await fresh(ls);
    assert.deepEqual(store.portfolios(), []);
    assert.match(store.warning() || '', /не удалось прочитать/);
    assert.ok(!(`${KEY}.bak` in ls.data));
    store.createPortfolio('P');
    assert.equal(ls.data[`${KEY}.bak`], bad); assert.equal(ls.data[V1], bad);
  });
  test('корректные данные v2 — без предупреждения', async () => {
    const { store } = await fresh(fakeStorage({ [KEY]: JSON.stringify({ version: 2, portfolios: [], transactions: [] }) }));
    assert.equal(store.warning(), null); assert.equal(store.persistent(), true);
  });
});

describe('портфели v2: тип и цели', () => {
  test('createPortfolio с kind и goals; неизвестный kind — ошибка', async () => {
    const { store, KINDS } = await fresh(fakeStorage());
    const id = store.createPortfolio('ИИС', { kind: 'iis', goals: { income_month: 5000, return_year: 0.12 } });
    assert.equal(store.portfolio(id).kind, 'iis'); assert.deepEqual(store.portfolio(id).goals, { income_month: 5000, return_year: 0.12 });
    assert.deepEqual(store.portfolio(store.createPortfolio('B')).goals, { income_month: null, return_year: null });
    rejects(() => store.createPortfolio('C', { kind: 'bank' }), /Неизвестный тип портфеля/);
    assert.ok(['broker', 'iis', 'deposit', 'npf', 'alt', 'other'].every((k) => k in KINDS));
  });
  test('updatePortfolio: цели сливаются частично, kind проверяется', async () => {
    const { store } = await fresh(fakeStorage());
    const id = store.createPortfolio('P', { goals: { income_month: 1000, return_year: 0.1 } });
    store.updatePortfolio(id, { goals: { income_month: 2500 } });
    assert.deepEqual(store.portfolio(id).goals, { income_month: 2500, return_year: 0.1 });
    store.updatePortfolio(id, { goals: { return_year: null } });
    assert.deepEqual(store.portfolio(id).goals, { income_month: 2500, return_year: null });
    store.updatePortfolio(id, { kind: 'alt' }); assert.equal(store.portfolio(id).kind, 'alt');
    rejects(() => store.updatePortfolio(id, { kind: 'zzz' }), /Неизвестный тип/);
  });
  test('удаление портфеля удаляет его активы и оценки', async () => {
    const { store } = await fresh(fakeStorage());
    const a = store.createPortfolio('A'), b = store.createPortfolio('B');
    const x = store.addAsset(a, { name: 'Вклад', class: 'deposit' }), y = store.addAsset(b, { name: 'Вклад', class: 'deposit' });
    store.addValuation(x, { date: '2024-01-01', value: 1 }); store.addValuation(y, { date: '2024-01-01', value: 2 });
    store.deletePortfolio(a);
    assert.deepEqual(store.assets().map((q) => q.id), [y]); assert.deepEqual(store.valuations(x), []); assert.equal(store.valuations(y).length, 1);
  });
});

describe('нерыночные активы и оценки', () => {
  test('addAsset / asset / assets(pid) / updateAsset; проверки названия и класса', async () => {
    const { store, ASSET_CLASSES } = await fresh(fakeStorage());
    const p = store.createPortfolio('P'), q = store.createPortfolio('Q');
    const a = store.addAsset(p, { name: ' Квартира ', class: 'real_estate', note: 'доля' });
    const b = store.addAsset(q, { name: 'Квартира' });                 // в другом портфеле то же имя можно
    assert.deepEqual(store.asset(a), { id: a, portfolio_id: p, name: 'Квартира', class: 'real_estate', note: 'доля' });
    assert.equal(store.asset(b).class, 'other');
    assert.deepEqual(store.assets(p).map((x) => x.id), [a]); assert.equal(store.assets().length, 2);
    rejects(() => store.addAsset(p, { name: 'квартира' }), /уже есть/);
    rejects(() => store.addAsset(p, { name: 'X', class: 'stock' }), /Неизвестный класс/);
    rejects(() => store.addAsset(p, { name: '  ' }), /Введите название актива/);
    rejects(() => store.addAsset(99, { name: 'X' }), /Портфель не найден/);
    store.updateAsset(a, { name: 'Доля в квартире', class: 'business', note: '' });
    assert.equal(store.asset(a).name, 'Доля в квартире'); assert.equal(store.asset(a).class, 'business');
    rejects(() => store.updateAsset(a, { class: 'zzz' }), /Неизвестный класс/);
    rejects(() => store.updateAsset(404, { name: 'x' }), /Актив не найден/);
    assert.equal(store.asset(404), null);
    assert.ok(['deposit', 'npf', 'real_estate', 'business', 'loan', 'precious', 'collectible', 'crypto', 'other'].every((k) => k in ASSET_CLASSES));
  });
  test('один счётчик nextId на портфели, активы, оценки и операции', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P');
    const a = store.addAsset(p, { name: 'A' });
    const v = store.addValuation(a, { date: '2024-01-01', value: 10 });
    const t = store.addTx(p, buy);
    assert.deepEqual([p, a, v, t], [p, p + 1, p + 2, p + 3]);
  });
  test('addValuation: на занятую дату заменяет и возвращает тот же id; сортировка; проверки', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P'); const a = store.addAsset(p, { name: 'A' });
    const v2 = store.addValuation(a, { date: '2024-06-30', value: 120 });
    const v1 = store.addValuation(a, { date: '2024-01-31', value: 100 });
    const same = store.addValuation(a, { date: '2024-06-30', value: 130 });
    assert.equal(same, v2);
    assert.deepEqual(store.valuations(a).map((x) => [x.id, x.date, x.value]), [[v1, '2024-01-31', 100], [v2, '2024-06-30', 130]]);
    rejects(() => store.addValuation(a, { date: '31.01.2024', value: 1 }), /ГГГГ-ММ-ДД/);
    rejects(() => store.addValuation(a, { date: '2024-02-30', value: 1 }), /Некорректная дата/);
    rejects(() => store.addValuation(a, { date: '2024-02-01', value: -1 }), /не меньше нуля/);
    rejects(() => store.addValuation(a, { date: '2024-02-01', value: '' }), /не меньше нуля/);
    rejects(() => store.addValuation(999, { date: '2024-02-01', value: 1 }), /Актив не найден/);
    store.addValuation(a, { date: '2024-02-01', value: 0 });   // ноль допустим (актив обесценился)
    store.deleteValuation(v1);
    assert.deepEqual(store.valuations(a).map((x) => x.date), ['2024-02-01', '2024-06-30']);
  });
  test('addTx нерыночного актива: qty/price не нужны; актив должен быть в портфеле; тикер и актив вместе — ошибка', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P'), q = store.createPortfolio('Q');
    const a = store.addAsset(p, { name: 'Вклад', class: 'deposit' });
    const id = store.addTx(p, { date: '2024-01-10', type: 'BUY', asset_id: a, amount: 100000 });
    store.addTx(p, { date: '2024-02-10', type: 'INCOME', asset_id: a, amount: 1250 });
    const t = store.transactions(p);
    assert.equal(t[0].id, id); assert.equal(t[0].asset_id, a); assert.equal(t[0].secid, null); assert.equal(t[0].amount, 100000);
    assert.equal(t[1].type, 'INCOME');
    rejects(() => store.addTx(q, { date: '2024-01-10', type: 'BUY', asset_id: a, amount: 1 }), /не найден в этом портфеле/);
    rejects(() => store.addTx(p, { date: '2024-01-10', type: 'BUY', asset_id: 999, amount: 1 }), /не найден в этом портфеле/);
    rejects(() => store.addTx(p, { date: '2024-01-10', type: 'BUY', secid: 'SBER', qty: 1, price: 1, asset_id: a }), /либо тикер, либо/);
    assert.equal(store.transactions(q).length, 0); assert.equal(store.transactions(p).length, 2);
  });
  test('deleteAsset каскадом: его оценки и операции; чужие остаются', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P');
    const a = store.addAsset(p, { name: 'A' }), b = store.addAsset(p, { name: 'B' });
    store.addValuation(a, { date: '2024-01-01', value: 1 }); store.addValuation(b, { date: '2024-01-01', value: 2 });
    store.addTx(p, { date: '2024-01-01', type: 'BUY', asset_id: a, amount: 10 });
    store.addTx(p, { date: '2024-01-01', type: 'BUY', asset_id: b, amount: 20 });
    store.addTx(p, buy);
    store.deleteAsset(a);
    assert.equal(store.asset(a), null); assert.deepEqual(store.valuations(a), []);
    const t = store.transactions(p);
    assert.equal(t.length, 2); assert.ok(t.every((x) => x.asset_id !== a));
    assert.equal(store.valuations(b).length, 1);
  });
});

describe('CSV с нерыночными активами', () => {
  const HEAD = 'date,type,secid,qty,price,amount,fee,note,asset,asset_class\n';
  test('asset без учёта регистра сопоставляется с существующим активом, новый создаётся с asset_class (по умолчанию other)', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P');
    const dep = store.addAsset(p, { name: 'Вклад', class: 'deposit' });
    const n = store.importCsv(p, HEAD + '2024-01-02,BUY,,,,50000,,,вклад,\n2024-01-03,BUY,,,,3000000,,,Квартира,real_estate\n'
      + '2024-01-04,INCOME,,,,20000,,аренда,КВАРТИРА,\n2024-01-05,BUY,,,,1000,,,Монеты,\n2024-01-06,BUY,SBER,10,250,,,,,\n');
    assert.equal(n, 5);
    const as = store.assets(p);
    assert.equal(as.length, 3);
    const flat = as.find((a) => a.name === 'Квартира'), coins = as.find((a) => a.name === 'Монеты');
    assert.equal(flat.class, 'real_estate'); assert.equal(coins.class, 'other');
    const t = store.transactions(p);
    assert.deepEqual(t.map((x) => x.asset_id), [dep, flat.id, flat.id, coins.id, null]);
    assert.equal(t[4].secid, 'SBER');
    assert.ok(t.every((x) => !('asset' in x) && !('asset_class' in x)), 'служебные поля CSV не попадают в операции');
  });
  test('атомарно: ошибка в любой строке — ни операций, ни новых активов, без записи', async () => {
    const ls = fakeStorage();
    const { store } = await fresh(ls);
    const p = store.createPortfolio('P');
    const sets = ls.sets;
    const ok = '2024-01-02,BUY,,,,50000,,,Новый актив,deposit\n';
    for (const [bad, re] of [['2024-01-03,BUY,,,,1,,,Другой,zzz\n', /неизвестный класс актива «zzz»/],
      ['2024-01-03,BUY,SBER,1,1,,,,Другой,\n', /либо тикер, либо/], ['2024-01-03,XX,,,,1,,,Другой,\n', /неизвестный тип/]]) {
      assert.throws(() => store.importCsv(p, HEAD + ok + bad), re);
      assert.deepEqual(store.assets(p), [], bad); assert.deepEqual(store.transactions(p), [], bad);
    }
    assert.equal(ls.sets, sets);
    const id = store.addAsset(p, { name: 'После' });
    assert.equal(id, p + 1, 'неудачный импорт не расходует id');
  });
  test('exportCsv: столбец asset в конце — только если есть операции с нерыночными активами; круг импорта', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P');
    store.addTx(p, buy);
    assert.equal(store.exportCsv(p).split('\n')[0], 'date,type,secid,qty,price,amount,fee,note');
    const a = store.addAsset(p, { name: 'Вклад, «Надёжный»', class: 'deposit' });
    store.addTx(p, { date: '2024-02-01', type: 'BUY', asset_id: a, amount: 1000 });
    const csv = store.exportCsv(p);
    const lines = csv.trim().split('\n');
    assert.equal(lines[0], 'date,type,secid,qty,price,amount,fee,note,asset');
    assert.ok(lines[2].endsWith('"Вклад, «Надёжный»"'), lines[2]);
    assert.ok(lines[1].endsWith(','), 'у рыночной операции asset пустой');
    const q = store.createPortfolio('Q');
    assert.equal(store.importCsv(q, csv), 2);
    assert.equal(store.assets(q)[0].name, 'Вклад, «Надёжный»');
    assert.equal(store.assets(q)[0].class, 'other', 'класс в выгрузку не входит');
  });
});

describe('JSON v2', () => {
  const v2doc = () => ({ version: 2, nextId: 20, portfolios: [{ id: 1, name: 'Пенсия', kind: 'npf', goals: { income_month: 1000, return_year: 0.1 } }],
    assets: [{ id: 2, portfolio_id: 1, name: 'НПФ', class: 'npf', note: '' }],
    valuations: [{ id: 3, asset_id: 2, date: '2024-12-31', value: 110 }, { id: 4, asset_id: 2, date: '2025-12-31', value: 125 }],
    transactions: [{ id: 5, portfolio_id: 1, date: '2024-01-10', type: 'BUY', asset_id: 2, amount: 100 }] });
  test('normalize v2: поля сохраняются; неизвестный kind → broker, плохие цели → null', async () => {
    const { normalize } = await fresh(fakeStorage());
    const s = normalize(v2doc());
    assert.equal(s.portfolios[0].kind, 'npf'); assert.deepEqual(s.portfolios[0].goals, { income_month: 1000, return_year: 0.1 });
    assert.equal(s.assets.length, 1); assert.equal(s.valuations.length, 2); assert.equal(s.transactions[0].asset_id, 2);
    const t = normalize({ ...v2doc(), portfolios: [{ id: 1, name: 'P', kind: 'zzz', goals: { income_month: -5, return_year: 'x' } }] });
    assert.equal(t.portfolios[0].kind, 'broker'); assert.deepEqual(t.portfolios[0].goals, { income_month: null, return_year: null });
    const noLists = normalize({ version: 2, portfolios: [], transactions: [] });
    assert.deepEqual([noLists.assets, noLists.valuations], [[], []]);
  });
  test('normalize v2: понятные ошибки по активам, оценкам и операциям', async () => {
    const { normalize } = await fresh(fakeStorage());
    const bad = (over, re) => rejects(() => normalize({ ...v2doc(), ...over }), re);
    bad({ assets: {} }, /должны быть массивами/);
    bad({ assets: [{ id: 2, portfolio_id: 9, name: 'x', class: 'npf' }] }, /Актив №1: портфеля с id 9 нет/);
    bad({ assets: [{ id: 2, portfolio_id: 1, name: '', class: 'npf' }], valuations: [], transactions: [] }, /Актив №1: не задано название/);
    bad({ assets: [{ id: 2, portfolio_id: 1, name: 'x', class: 'stock' }] }, /Актив №1: неизвестный класс «stock»/);
    bad({ valuations: [{ id: 3, asset_id: 77, date: '2024-12-31', value: 1 }] }, /Оценка №1: актива с id 77 нет/);
    bad({ valuations: [{ id: 3, asset_id: 2, date: '2024-13-01', value: 1 }] }, /Оценка №1: дата/);
    bad({ valuations: [{ id: 3, asset_id: 2, date: '2024-12-31', value: -1 }] }, /Оценка №1: стоимость/);
    bad({ transactions: [{ id: 5, portfolio_id: 1, date: '2024-01-10', type: 'BUY', secid: 'SBER', asset_id: 2, amount: 1 }] }, /и тикер, и нерыночный актив/);
    bad({ portfolios: [...v2doc().portfolios, { id: 6, name: 'Другой' }], transactions: [{ id: 5, portfolio_id: 6, date: '2024-01-10', type: 'BUY', asset_id: 2, amount: 1 }] },
      /актива с id 2 нет в этом портфеле/);
  });
  test('normalize: несуществующая календарная дата операции (2024-02-30) — ошибка, как у оценок и в форме', async () => {
    const { normalize } = await fresh(fakeStorage());
    rejects(() => normalize({ version: 2, portfolios: [{ id: 1, name: 'P' }], transactions: [{ id: 2, portfolio_id: 1, date: '2024-02-30', type: 'DEPOSIT', amount: 1 }] }),
      /Операция №1: дата «2024-02-30»/);
  });
  test('merge v2: одноимённые портфели и активы сливаются, своя оценка на занятую дату не перезаписывается', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('ПЕНСИЯ');
    const a = store.addAsset(p, { name: 'нпф', class: 'npf' });
    store.addValuation(a, { date: '2024-12-31', value: 999 });
    assert.equal(store.importJson(JSON.stringify(v2doc()), 'merge'), 1);
    assert.equal(store.portfolios().length, 1); assert.equal(store.assets().length, 1);
    assert.deepEqual(store.valuations(a).map((v) => [v.date, v.value]), [['2024-12-31', 999], ['2025-12-31', 125]]);
    const t = store.transactions(p);
    assert.equal(t.length, 1); assert.equal(t[0].asset_id, a);
    const st = store.state();
    const ids = [...st.portfolios, ...st.assets, ...st.valuations, ...st.transactions].map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length, 'id уникальны во всех списках');
  });
  test('merge v2 в пустое хранилище: новые id, ссылки актив → портфель и операция → актив пересчитаны', async () => {
    const { store } = await fresh(fakeStorage());
    store.createPortfolio('X'); store.createPortfolio('Y');   // занять id 1 и 2
    store.importJson(JSON.stringify(v2doc()), 'merge');
    const st = store.state();
    const pf = st.portfolios.find((x) => x.name === 'Пенсия');
    const as = st.assets[0];
    assert.equal(as.portfolio_id, pf.id);
    assert.ok(st.valuations.every((v) => v.asset_id === as.id));
    assert.equal(st.transactions[0].asset_id, as.id); assert.equal(st.transactions[0].portfolio_id, pf.id);
  });
  test('exportJson → importJson v2: круг с активами, оценками и целями', async () => {
    const a = (await fresh(fakeStorage())).store;
    a.importJson(JSON.stringify(v2doc()));
    const text = a.exportJson();
    const b = (await fresh(fakeStorage())).store;
    b.importJson(text);
    assert.deepEqual(b.state(), a.state());
  });
  test('importJson v1 поддерживается (мигрирует)', async () => {
    const { store } = await fresh(fakeStorage());
    assert.equal(store.importJson(JSON.stringify(V1_DOC)), 1);
    assert.equal(store.portfolio(1).kind, 'broker'); assert.equal(store.state().version, 2);
  });
  test('replace: текущие данные уходят в .bak', async () => {
    const ls = fakeStorage();
    const { store } = await fresh(ls);
    store.createPortfolio('Мой');
    store.importJson(JSON.stringify(v2doc()), 'replace');
    assert.match(ls.data[`${KEY}.bak`] || '', /"Мой"/);
    assert.deepEqual(store.portfolios().map((p) => p.name), ['Пенсия']);
  });
});

describe('пример (EXAMPLE_STATE)', () => {
  test('exampleState — копия, в localStorage ничего не пишется', async () => {
    const ls = fakeStorage();
    const { store } = await fresh(ls);
    const ex = store.exampleState();
    assert.equal(ex.portfolios.length, 3);
    ex.portfolios[0].name = 'изменено';
    assert.notEqual(store.exampleState().portfolios[0].name, 'изменено');
    assert.equal(ls.sets, 0); assert.deepEqual(ls.data, {}); assert.equal(store.isEmpty(), true);
  });
  test('loadExample: добавляет 3 портфеля к своим, совпавшие названия — « (пример)», « (пример 2)»', async () => {
    const { store } = await fresh(fakeStorage());
    const ex = store.exampleState();
    const mine = store.createPortfolio(ex.portfolios[0].name.toUpperCase());
    store.addTx(mine, buy);
    store.createPortfolio(`${ex.portfolios[0].name} (пример)`);
    const ids = store.loadExample();
    assert.equal(ids.length, 3);
    const names = ids.map((id) => store.portfolio(id).name);
    assert.equal(names[0], `${ex.portfolios[0].name} (пример 2)`);
    assert.deepEqual(names.slice(1), ex.portfolios.slice(1).map((p) => p.name));
    assert.equal(store.transactions(mine).length, 1, 'свои операции не тронуты');
    const total = ids.reduce((s, id) => s + store.transactions(id).length, 0);
    assert.equal(total, ex.transactions.length);
    assert.equal(store.assets().length, ex.assets.length);
    assert.equal(store.state().valuations.length, ex.valuations.length);
    const again = store.loadExample();
    assert.equal(store.portfolio(again[1]).name, `${ex.portfolios[1].name} (пример)`);
  });
});

// ============================================================ круг 2: мягкая миграция, резервные копии, addTxBatch
describe('migrateV1 (мягкая миграция)', () => {
  const doc = () => ({ version: 1, nextId: 30, portfolios: [{ id: 1, name: 'Хороший' }, { id: 'x', name: 'Битый' }, { id: 3, name: 'Второй' }],
    transactions: [
      { id: 10, portfolio_id: 1, date: '2024-01-03', type: 'DEPOSIT', amount: 100 },
      { id: 11, portfolio_id: 1, date: '2024-13-03', type: 'DEPOSIT', amount: 1 },     // битая дата
      { id: 12, portfolio_id: 'x', date: '2024-01-03', type: 'DEPOSIT', amount: 1 },   // операция битого портфеля
      { id: 13, portfolio_id: 3, date: '2024-01-04', type: 'GIFT', amount: 1 },        // неизвестный тип
      { id: 14, portfolio_id: 3, date: '2024-01-05', type: 'DEPOSIT', amount: 50 }] });
  test('битые портфели и операции пропускаются (и операции пропущенного портфеля), номера — исходные', async () => {
    const { migrateV1 } = await fresh(fakeStorage());
    const { state, skipped } = migrateV1(doc());
    assert.deepEqual(state.portfolios.map((p) => p.name), ['Хороший', 'Второй']);
    assert.deepEqual(state.transactions.map((t) => t.id), [10, 14]);
    assert.equal(skipped.length, 3, skipped.join(' | '));
    assert.ok(skipped.some((s) => /Портфель №2/.test(s)));
    assert.ok(skipped.some((s) => /Операция №2/.test(s)));
    assert.ok(skipped.some((s) => /Операция №4/.test(s)));
    assert.equal(state.version, 2); assert.ok(state.nextId >= 30);
  });
  test('корректный v1 — без пропусков; в store.warning() — список пропущенного, ключ v1 не трогается', async () => {
    const { migrateV1 } = await fresh(fakeStorage());
    assert.deepEqual(migrateV1(V1_DOC).skipped, []);
    const src = JSON.stringify(doc());
    const ls = fakeStorage({ [V1]: src });
    const { store } = await fresh(ls);
    assert.equal(store.portfolios().length, 2);
    assert.match(store.warning() || '', /пропущены записи \(3\)/);
    store.createPortfolio('Новый');
    assert.equal(ls.data[V1], src); assert.ok(!(`${KEY}.bak` in ls.data), 'частично перенесённые данные не уходят в .bak');
  });
  test('импорт JSON остаётся строгим', async () => {
    const { store } = await fresh(fakeStorage());
    rejects(() => store.importJson(JSON.stringify(doc())), /Портфель №2/);
    assert.deepEqual(store.portfolios(), []);
  });
});

describe('normalize: даты и дубли оценок', () => {
  test('две оценки одного актива на одну дату — остаётся последняя, без ошибки', async () => {
    const { normalize } = await fresh(fakeStorage());
    const s = normalize({ version: 2, portfolios: [{ id: 1, name: 'P' }], assets: [{ id: 2, portfolio_id: 1, name: 'A', class: 'npf' }],
      valuations: [{ id: 3, asset_id: 2, date: '2024-01-01', value: 1 }, { id: 4, asset_id: 2, date: '2024-01-02', value: 5 }, { id: 5, asset_id: 2, date: '2024-01-01', value: 2 }], transactions: [] });
    assert.deepEqual(s.valuations.filter((v) => v.date === '2024-01-01').map((v) => v.value), [2]);
    assert.equal(s.valuations.length, 2);
  });
});

describe('резервные копии', () => {
  const v2 = (name) => JSON.stringify({ version: 2, nextId: 5, portfolios: [{ id: 1, name }], transactions: [] });
  test('replace трижды: .bak — последняя, .bak.1/.bak.2 — предыдущие, метки новыми первыми (не больше 3)', async () => {
    const ls = fakeStorage();
    const { store } = await fresh(ls);
    store.createPortfolio('Исходный');
    for (const n of ['A', 'B', 'C', 'D']) store.importJson(v2(n), 'replace');
    assert.match(ls.data[`${KEY}.bak`], /"C"/); assert.match(ls.data[`${KEY}.bak.1`], /"B"/); assert.match(ls.data[`${KEY}.bak.2`], /"A"/);
    assert.ok(!(`${KEY}.bak.3` in ls.data));
    const meta = JSON.parse(ls.data[`${KEY}.bak.meta`]);
    assert.equal(meta.length, 3); assert.ok(meta.every((x) => !Number.isNaN(Date.parse(x))));
    assert.deepEqual([...meta].sort().reverse(), meta, 'новые первыми');
    assert.deepEqual(store.portfolios().map((p) => p.name), ['D']);
  });
  test('нечитаемые данные уходят в .bak перед первой записью, прежняя копия сдвигается в .bak.1', async () => {
    const ls = fakeStorage({ [KEY]: '{битый', [`${KEY}.bak`]: 'старая копия' });
    const { store } = await fresh(ls);
    assert.match(store.warning() || '', /не удалось прочитать/);
    store.createPortfolio('P');
    assert.equal(ls.data[`${KEY}.bak`], '{битый'); assert.equal(ls.data[`${KEY}.bak.1`], 'старая копия');
  });
});

describe('addTxBatch', () => {
  test('атомарно: пара DEPOSIT + BUY актива → массив id', async () => {
    const { store } = await fresh(fakeStorage());
    const p = store.createPortfolio('P'); const a = store.addAsset(p, { name: 'Вклад', class: 'deposit' });
    let calls = 0; store.subscribe(() => calls++);
    const ids = store.addTxBatch([{ portfolio_id: p, date: '2024-01-10', type: 'DEPOSIT', amount: 1000 }, { portfolio_id: p, date: '2024-01-10', type: 'BUY', asset_id: a, amount: 1000 }]);
    assert.equal(ids.length, 2); assert.ok(ids[1] === ids[0] + 1);
    assert.deepEqual(store.transactions(p).map((t) => [t.id, t.type, t.asset_id]), [[ids[0], 'DEPOSIT', null], [ids[1], 'BUY', a]]);
    assert.equal(calls, 1, 'одно уведомление на пачку');
  });
  test('ошибка в любой операции — ничего не добавлено, «Операция N: …»', async () => {
    const ls = fakeStorage();
    const { store } = await fresh(ls);
    const p = store.createPortfolio('P');
    const sets = ls.sets;
    rejects(() => store.addTxBatch([{ portfolio_id: p, date: '2024-01-10', type: 'DEPOSIT', amount: 1 }, { portfolio_id: p, date: '2024-01-10', type: 'GIFT', amount: 1 }]), /^Операция 2: .*неизвестный тип/);
    rejects(() => store.addTxBatch([{ portfolio_id: 99, date: '2024-01-10', type: 'DEPOSIT', amount: 1 }]), /^Операция 1: портфель не найден/);
    rejects(() => store.addTxBatch([]), /Нет операций/);
    assert.deepEqual(store.transactions(p), []); assert.equal(ls.sets, sets);
    assert.equal(store.addTxBatch([{ portfolio_id: p, date: '2024-01-10', type: 'DEPOSIT', amount: 1 }])[0], p + 1, 'неудачная пачка не расходует id');
  });
});
