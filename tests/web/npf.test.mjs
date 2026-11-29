// web/lib/npf.js: загрузка кусков и расчёты «Пенсионной индустрии». Эталон — числа, посчитанные кодом исходного
// приложения «Монитор портфелей НПФ» (NPF_platform-1.html, сборка 15.11.2026) на тех же данных; сеть не нужна.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, response } from './_helpers.mjs';
import * as npf from '../../web/lib/npf.js';

const DIR = path.join(ROOT, 'public', 'data');
const expectedRequests = 1 + JSON.parse(fs.readFileSync(path.join(DIR, 'npf', 'manifest.json'), 'utf8')).files.length;
const fsFetch = async (url) => {
  if (/^https?:\/\//.test(url)) throw new Error(`Сеть в тестах запрещена: ${url}`);
  const p = path.join(DIR, url.split('public/data/').pop().split('?')[0]);
  return fs.existsSync(p) ? response(fs.readFileSync(p, 'utf8')) : response('', { status: 404 });
};
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≠ ${b}`);

const progress = [];
const db = await npf.loadNpf({ fetchImpl: fsFetch, base: 'public/data/', onProgress: (p) => progress.push(p) });
const ix = npf.buildIndex(db);
npf.attachYields(ix, await npf.loadYields({ fetchImpl: fsFetch, base: 'public/data/' }));

test('loadNpf: куски склеены в исходную базу, прогресс доходит до 100%', () => {
  assert.equal(db.comp.length, 2525);
  assert.equal(db.struct.length, 3829);
  assert.equal(db.funds.length, 33);
  assert.equal(db.inst.length, 18016);
  assert.equal(db.names.length, 11637);
  assert.equal(db.built, '2026-11-15');
  assert.equal(progress.at(-1).loaded, progress.at(-1).total);
  assert.deepEqual(db.comp.map((c) => c.f), db.comp.map((c) => c.f).sort((a, b) => a - b));
});
test('loadNpf: ошибка HTTP не глотается', async () => {
  await assert.rejects(npf.loadNpf({ fetchImpl: async () => response('', { status: 404 }) }), /HTTP 404/);
});
test('buildIndex: месяцы и счётчики', () => {
  assert.equal(ix.months.length, 119);
  assert.equal(ix.months[0], '2016-12');
  assert.equal(ix.months.at(-1), '2026-10');
  const d = npf.dataOverview(ix, 0);
  assert.equal(d.nCompRows, 303152);
  assert.equal(d.nGroups, 592);
  assert.equal(d.coverage.length, 33);
});

test('Рынок: резервы по отчётности Банка России за I квартал 2026 года', () => {
  const m = npf.marketOverview(ix, { kind: 0, src: 'struct', month: '2026-03' });
  assert.equal(m.rows.length, 32);
  assert.equal(m.withSh, 32);
  assert.equal(m.withAum, 32);
  near(m.totAum, 3166787773734.94);
  near(m.weighted[0], 29.309628706238122);
  near(m.simple[0], 42.61318125000001);
  assert.equal(m.top[0].f.id, 'npfb');
  assert.equal(m.top[0].aum, 666486952714.24);
  assert.equal(m.rows.find((r) => r.f.id === 'sber').aum, 584791984289.78);
});
test('Рынок: расчёт по составу, резервы / накопления / вместе', () => {
  const a = npf.marketOverview(ix, { kind: 0, src: 'comp', month: '2026-03' });
  assert.equal(a.wn, 26); near(a.wa, 2204502350072.53); near(a.weighted[0], 38.42143758492945); near(a.simple[0], 40.756240550378045);
  const b = npf.marketOverview(ix, { kind: 1, src: 'comp', month: '2025-12' });
  near(b.totAum, 3646640500756.11); near(b.weighted[0], 50.112548696416184); assert.equal(b.top[0].f.name, 'НПФ ВТБ');
  const c = npf.marketOverview(ix, { kind: 'all', src: 'comp', month: '2026-03' });
  assert.equal(c.src, 'comp'); near(c.totAum, 5771894924624.42); near(c.weighted[6], 7.4390921793840645);
  assert.equal(c.top[0].f.name, 'НПФ Сбербанка');
});
test('Рынок: структура взвешивается по отчётным объёмам отдельно для ПР и ПН', () => {
  const options = { src: 'struct', month: '2026-06' };
  const m = npf.marketOverview(ix, { ...options, kind: 'all' });
  assert.equal(m.src, 'struct');
  assert.equal(m.top[0].f.id, 'sber');
  assert.equal(m.top[0].aum, 618866035005.45 + 780483713505.44);
  const acc = npf.marketOverview(ix, { ...options, kind: 1 });
  assert.equal(acc.top[0].f.id, 'vtb');
  assert.equal(acc.top[0].aum, 1019806174314.52);
  assert.ok(acc.wa < acc.totAum, 'объём без структуры входит в рейтинг, но не в график');
  const series = [0, 1, 'all'].map((kind) => npf.marketSeries(ix, { kind, src: 'struct', mode: 'value' }));
  const [res, pn, all] = series.map(({ cols }) => cols.at(-1));
  assert.deepEqual(series[2].cols.slice(-3).map((x) => x.month), ['2025-12', '2026-03', '2026-06']);
  near(all.v[0], 3.043619825970491, 1e-10);
  near(all.v[0], res.v[0] + pn.v[0], 1e-10);
  near(all.aum, m.wa);
  near(npf.marketSeries(ix, { kind: 'all', src: 'struct' }).cols.at(-1).v[0], all.v[0] * 1e14 / all.aum);
  const annual = npf.marketOverview(ix, { kind: 1, src: 'struct', month: '2025-12' });
  assert.equal(annual.top[0].aum, 1010115872249.8);
  const historic = npf.marketOverview(ix, { kind: 1, src: 'struct', month: '2013-12' });
  assert.equal(historic.top[0].f.id, 'x-lukoil-garant');
  assert.equal(historic.top[0].i, undefined);
  assert.equal(historic.withSh, 0);
});
test('Рынок: месяц по умолчанию и сортировка', () => {
  const m = npf.marketOverview(ix, { kind: 0, src: 'struct' });
  assert.equal(m.month, '2026-06');
  assert.ok(m.avail.some((x) => x.month === m.month));
  const byName = npf.sortMarketRows(ix, m.rows, { sort: 'name', dir: 1 });
  assert.equal(byName.length, m.rows.length);
  const ser = npf.marketSeries(ix, { kind: 0, mode: 'share' });
  const last = ser.cols.at(-1);
  if (last.v) near(Object.values(last.v).reduce((a, b) => a + b, 0), 100, 1e-6);
});

test('Фонд: Сбербанк (резервы, состав) на последнюю дату — эталон', () => {
  const fi = ix.F.findIndex((f) => f.id === 'sber');
  assert.equal(fi, 24);
  const v = npf.fundView(ix, { fi, kind: 0, src: 'comp' });
  assert.equal(v.dates.length, 64);
  assert.equal(v.date, '2026-03-31');
  near(v.kpi.aum, 584573551355.48);
  assert.equal(v.kpi.nav, null);
  near(v.kpi.ofzValue, 338857395649.89);
  near(v.kpi.deltaPct, 2.4091274858093925);
  near(v.kpi.top5Share, 27.28900611608291);
  assert.equal(v.kpi.nPositions, 251); assert.equal(v.kpi.nRows, 251);
  assert.equal(v.pos[0].name, '26247RMFS'); near(v.pos[0].value, 48592156264.79);
  const s = npf.fundView(ix, { fi, kind: 0, src: 'struct' });
  assert.equal(s.dates.length, 87); assert.equal(s.date, '2026-10-31'); near(s.kpi.ofz, 58.98);
});
test('Фонд: серии, состав, эмитенты, сравнение дат, сверка, источники', () => {
  const fi = 24, v = npf.fundView(ix, { fi, kind: 0, src: 'comp' });
  const st = npf.fundStructureSeries(ix, v, { stack: 'share' });
  assert.equal(st.cols.length, 64);
  near(Object.values(st.cols.at(-1).v).reduce((a, b) => a + b, 0), 100, 1e-6);
  assert.equal(npf.fundVolumeSeries(ix, v).series[0].v.length, v.dates.length);
  const h = npf.fundHoldings(ix, v, { q: '26247RMFS' });
  assert.equal(h.list.length, 1); assert.equal(h.total, 251);
  assert.ok(npf.fundIssuers(ix, v).list[0].value >= npf.fundIssuers(ix, v).list[1].value);
  const c = npf.fundCompareDates(ix, v, {});
  assert.equal(c.to, v.date); assert.ok(c.rows.length > 0);
  const r = npf.fundRecon(ix, { fi, kind: 0, month: '2026-03' });
  assert.ok(r.supported && r.comp && r.struct && r.rows.length > 0);
  assert.equal(npf.fundRecon(ix, { fi, kind: 'all', month: '2026-03' }).supported, false);
  const so = npf.fundSources(ix, fi);
  assert.equal(so.comps.length, npf.fundKinds(ix, fi).reduce((a, k) => a + ix.compBy.get(fi + '|' + k).length, 0));
  assert.equal(so.stats.matched + so.stats.rounded + so.stats.recomputed + so.stats.noTotal, so.comps.length);
});
test('Фонд: без состава src принудительно struct; kind подменяется доступным', () => {
  const fi = ix.F.findIndex((f) => !f.comp);
  assert.ok(fi >= 0);
  const v = npf.fundView(ix, { fi, kind: 0, src: 'comp' });
  assert.equal(v.src, 'struct'); assert.equal(v.isComp, false);
});

test('Сравнение фондов', () => {
  const c = npf.compareFunds(ix, { kind: 0, metric: 'aum', src: 'struct' });
  assert.equal(c.src, 'comp'); assert.equal(c.funds.length, 5);
  assert.equal(c.series.length, 5); assert.ok(c.xs.includes(c.month));
  const s = npf.compareFunds(ix, { funds: [24, 20], kind: 0, metric: '0', src: 'struct', month: '2026-03' });
  assert.equal(s.bars.length, 2); assert.equal(s.src, 'struct');
});

test('Бумаги и эмитенты: март 2026 — эталон; поиск', () => {
  const o = npf.securitiesOverview(ix, { kind: 0, month: '2026-03' });
  near(o.total, 2204502350072.53);
  assert.equal(o.groups[0].name, 'Министерство финансов Российской Федерации');
  near(o.groups[0].value, 881468921596.4504);
  const d = npf.securityDetail(ix, { kind: 0, month: '2026-03', sel: { t: 'g', id: o.groups[0].id } });
  near(d.total, 881468921596.4504); assert.ok(d.nHolders > 10); assert.equal(d.series[0].name, 'Все фонды');
  const i = npf.securityDetail(ix, { kind: 0, month: '2026-03', sel: { t: 'i', id: o.instruments[0].key } });
  assert.ok(i.title && i.total > 0 && i.nHolders > 0);
  assert.equal(npf.securityDetail(ix, { kind: 0, month: '2026-03', sel: { t: 'i', id: 'i:XX0000000000' } }), null);
  const q = npf.securitiesOverview(ix, { kind: 0, month: '2026-03', q: 'сбербанк' });
  assert.ok(q.groups.length > 0);
  const nothing = npf.securitiesOverview(ix, { kind: 0, month: '2026-03', q: 'zzzzqqqq' });
  assert.equal(nothing.groups.length + nothing.instruments.length + nothing.historical.length, 0);
  const g = npf.searchGlobal(ix, 'сбер');
  assert.ok(g.funds.length > 0 && g.funds.length <= 6);
  assert.deepEqual(npf.searchGlobal(ix, 'с'), { funds: [], groups: [], insts: [] });
});

test('Таблицы для CSV', () => {
  assert.equal(npf.aumTable(ix).length, 2525);
  assert.ok(npf.structureTable(ix).length >= 3829);
});

test('combine: резервы + накопления складываются; без СЧА одного из портфелей СЧА неизвестна', () => {
  const mini = { notes: ['n0'] };
  const x = { db: mini };
  const p = (k, t, nav) => ({ k, d: '2025-12-31', c: { 0: t / 2 }, s: { 0: t / 2 }, t, nav, nl: 0, n: [] });
  const o = npf.combine(x, [p(0, 100, 90), p(1, 300, null)]);
  assert.equal(o.aum, 400); assert.equal(o.nav, null); assert.equal(o.c[0], 200);
  assert.equal(npf.combine(x, [p(0, 100, 90), p(1, 300, 280)]).nav, 370);
  assert.equal(npf.combine(x, [p(0, 1), undefined]), null);
  assert.deepEqual(npf.sharesComp({ aum: 200, c: { 0: 50 }, s: {} }, 'class'), { 0: 25 });
  assert.deepEqual(npf.sharesComp({ aum: null, c: { 0: 50 }, s: {} }, 'class'), {});
});

// ---------------------------------------------------------------- загрузчик: устойчивость
const tracked = (over = {}) => {
  const urls = []; let active = 0, maxActive = 0;
  const f = async (url, opts) => {
    urls.push(url); active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    try { return over[url.split('/').pop().split('?')[0]]?.(url, opts) ?? fsFetch(url); } finally { active--; }
  };
  return { f, urls, max: () => maxActive };
};
test('loadNpf: версия ?v=sha256[:8] в URL кусков, manifest без версии, параллелизм ≤ 4', async () => {
  const t = tracked();
  await npf.loadNpf({ fetchImpl: t.f, base: 'public/data/' });
  const man = JSON.parse(fs.readFileSync(path.join(DIR, 'npf', 'manifest.json'), 'utf8'));
  assert.equal(t.urls[0], 'public/data/npf/manifest.json');
  for (const x of man.files) assert.ok(t.urls.includes(`public/data/npf/${x.name}?v=${x.sha256.slice(0, 8)}`), x.name);
  assert.equal(t.urls.length, man.files.length + 1);
  assert.ok(t.max() <= 4 && t.max() > 1, `параллелизм ${t.max()}`);
});
test('loadNpf: records из manifest не совпадают с куском → «устарел или повреждён»', async () => {
  const man = JSON.parse(fs.readFileSync(path.join(DIR, 'npf', 'manifest.json'), 'utf8'));
  man.files.find((x) => x.name === 'struct.json').records += 1;
  const t = tracked({ 'manifest.json': () => response(man) });
  await assert.rejects(npf.loadNpf({ fetchImpl: t.f, base: 'public/data/' }), /НПФ: файл struct\.json устарел или повреждён, обновите страницу/);
});
test('loadNpf: HTML шлюза со статусом 200 → «некорректный JSON»', async () => {
  const t = tracked({ 'names.json': () => response('<html>502 Bad Gateway</html>') });
  await assert.rejects(npf.loadNpf({ fetchImpl: t.f, base: 'public/data/' }), /НПФ: names\.json — некорректный JSON/);
});
test('loadNpf: после первой ошибки новые запросы не стартуют и signal отменяется', async () => {
  const sigs = [];
  const t = tracked({ 'meta.json': () => response('', { status: 500 }) });
  const f = (u, o) => { sigs.push(o.signal); return t.f(u, o); };
  await assert.rejects(npf.loadNpf({ fetchImpl: f, base: 'public/data/' }), /HTTP 500/);
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(t.urls.length < expectedRequests, `запросов ${t.urls.length}`);
  assert.ok(sigs.every((s) => s.aborted));
});
test('getNpf: параллельные вызовы делят один набор запросов; ошибка сбрасывает кэш', async () => {
  npf.clearNpfCache();
  const t = tracked();
  const [a, b] = await Promise.all([npf.getNpf({ fetchImpl: t.f, base: 'public/data/' }), npf.getNpf({ fetchImpl: t.f, base: 'public/data/' })]);
  assert.equal(a, b);
  assert.equal(t.urls.length, expectedRequests);
  assert.equal(await npf.getNpf({ fetchImpl: t.f }), a);
  assert.equal(t.urls.length, expectedRequests);
  npf.clearNpfCache();
  const bad = tracked({ 'manifest.json': () => response('', { status: 503 }) });
  await assert.rejects(npf.getNpf({ fetchImpl: bad.f, base: 'public/data/' }), /HTTP 503/);
  const ok = tracked();
  assert.ok(await npf.getNpf({ fetchImpl: ok.f, base: 'public/data/' }));
  assert.equal(ok.urls.length, expectedRequests);
  npf.clearNpfCache();
});

// ---------------------------------------------------------------- арифметика для UI
test('rowShare / groupShare / topShare: доли от АУМ и защита от 0/NaN', () => {
  near(npf.rowShare(25, 200), 12.5);
  for (const aum of [0, -1, NaN, null, undefined, Infinity]) assert.equal(npf.rowShare(1, aum), null);
  assert.equal(npf.rowShare(NaN, 100), null);
  assert.equal(npf.rowShare('5', 100), null);
  near(npf.groupShare([10, { value: 30 }], 200), 20);
  assert.equal(npf.groupShare([10], 0), null);
  near(npf.topShare([{ value: 50 }, { value: 30 }, { value: 20 }], 2, 200), 40);
  assert.equal(npf.topShare([], 5, 100), 0);
  assert.equal(npf.topShare([{ value: 1 }], 5, null), null);
});
test('compareDelta / diffOf / barFrac / reconFlag', () => {
  const d = npf.compareDelta(100, 125);
  near(d.abs, 25); near(d.pct, 25);
  assert.deepEqual(npf.compareDelta(0, 5), { abs: 5, pct: null });
  assert.equal(npf.compareDelta(null, 5), null);
  assert.equal(npf.compareDelta(1, NaN), null);
  near(npf.diffOf(3, 5.5), 2.5); assert.equal(npf.diffOf(null, 1), null); assert.equal(npf.diffOf(1, NaN), null);
  near(npf.barFrac(-5, 10), .5); assert.equal(npf.barFrac(20, 10), 1); assert.equal(npf.barFrac(1, 0), null); assert.equal(npf.barFrac(1, NaN), null);
  assert.deepEqual(npf.reconFlag(-2), { diff: -2, abs: 2, flag: true });
  assert.equal(npf.reconFlag(1.99).flag, false);
  assert.equal(npf.reconFlag(3, 5).flag, false);
  assert.equal(npf.reconFlag(null), null); assert.equal(npf.reconFlag(NaN), null);
});
test('securityDetail: инструмент есть в INST, но ни в одном составе → пустой результат', () => {
  const ix2 = npf.buildIndex({ ...db, names: [...db.names, 'Фантом'], isins: [...db.isins, 'ZZ0000000000'], inst: [...db.inst, [db.names.length, db.isins.length, 0, 0, 0, db.groups.length]], groups: [...db.groups, 'Фантом'] });
  const gid = db.groups.length;
  for (const sel of [{ t: 'g', id: gid }, { t: 'i', id: npf.instKey(ix2, ix2.INST.at(-1)) }]) {
    const d = npf.securityDetail(ix2, { kind: 0, month: '2026-03', sel });
    assert.ok(d); assert.deepEqual(d.xs, []); assert.equal(d.first, null); assert.equal(d.last, null); assert.equal(d.maxMonth, null);
    assert.deepEqual(d.holders, []); assert.equal(d.total, 0); assert.deepEqual(d.series.map((x) => x.v), [[]]);
  }
});

// ---------------------------------------------------------------- рейтинги: доходность и активы по годам (yields.json)
// Эталоны — ячейки присланного xlsx «Данные 1.xlsx» (Банк России), тыс. руб. × 1000.
const yraw = await npf.loadYields({ fetchImpl: fsFetch, base: 'public/data/' });
const yix = npf.attachYields(npf.buildIndex(db), yraw);
const mk = (funds) => npf.attachYields({}, { built: 'x', source: 's', metrics: {}, years: [2023, 2024, 2025], funds: funds.map(([id, rows, matched = true]) => ({ id, name: id.toUpperCase(), matched, rows })) });
const R = (assets, reserves, net, accum = null, anet = null) => ({ assets, reserves, accum, y_res_net: net, y_res_gross: net == null ? null : net + 1, y_res_calc: null, y_acc_net: anet, y_acc_gross: null, y_acc_accounts: null });

test('loadYields: manifest.yields, records и ошибки', async () => {
  assert.equal(yraw.funds.length, 157);
  assert.deepEqual(yraw.years, [2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]);
  const urls = [];
  const spy = async (u) => { urls.push(u); return fsFetch(u); };
  await npf.loadYields({ fetchImpl: spy, base: 'public/data/' });
  assert.match(urls[1], /yields\.json\?v=[0-9a-f]{8}$/);
  await assert.rejects(npf.loadYields({ fetchImpl: async (u) => (u.includes('manifest') ? response({ files: [{}] }) : fsFetch(u)), base: 'public/data/' }), /устарел/);
  await assert.rejects(npf.loadYields({ fetchImpl: async (u) => (u.includes('yields') ? response({ funds: [], years: [] }) : fsFetch(u)), base: 'public/data/' }), /устарел/);
  await assert.rejects(npf.loadYields({ fetchImpl: async () => response('', { status: 500 }) }), /HTTP 500/);
});
test('эталоны из xlsx: ПСБ и Сбербанк за 2025', () => {
  const g = (id) => yix.yields.byId.get(id).rows[2025];
  const psb = g('psb'), sb = g('sber');
  near(psb.assets, 22047825218.44); near(psb.reserves, 16657754311.11);
  assert.deepEqual([psb.y_res_net, psb.y_res_gross, psb.y_res_calc], [16.82, 20.33, 15.23]);
  assert.deepEqual([psb.y_acc_net, psb.y_acc_gross, psb.y_acc_accounts], [15.8, 20.48, 16.04]);
  assert.deepEqual([sb.y_res_net, sb.y_res_gross, sb.y_res_calc], [12.67, 14.8, 12.13]);
  const rows = npf.rankingRows(yix, { year: 2025, kind: 0, metric: 'y_res_net' });
  assert.equal(rows.find((x) => x.id === 'psb').value, 16.82);
  assert.equal(rows.find((x) => x.id === 'aviapolis').rank, 1);   // 24,38 % — максимум года
});
test('rankingYears / rankingMetrics', () => {
  assert.deepEqual(npf.rankingYears(yix).slice(0, 3), [2025, 2024, 2023]);
  assert.equal(npf.rankingYears(yix).at(-1), 2013);
  assert.ok(npf.rankingMetrics(yix).some((m) => m.key === 'y_acc_accounts' && m.unit === '% годовых'));
  assert.deepEqual(npf.rankingYears({}), []);
  assert.deepEqual(npf.rankingRows({}, { year: 2025 }), []);
});
test('rankingRows: порядок, ничьи, пропуски, доля рынка, смена места', () => {
  const ix = mk([
    ['a', { 2024: R(100, 100, 5), 2025: R(100, 100, 7) }],
    ['b', { 2024: R(300, 300, 9), 2025: R(300, 300, 7) }],            // ничья с a в 2025
    ['c', { 2024: R(600, 600, 1), 2025: R(600, 600, 3) }],
    ['d', { 2025: R(0, 0, null) }],                                   // нет значения → не ранжируется
    ['x-e', { 2025: R(null, 50, 9) }, false],                         // активы null
  ]);
  const desc = npf.rankingRows(ix, { year: 2025, kind: 0, metric: 'yield_net' });
  assert.deepEqual(desc.map((r) => [r.id, r.rank]), [['x-e', 1], ['b', 2], ['a', 2], ['c', 4]]);   // 1,2,2,4; при ничьей — больший актив выше
  assert.equal(desc.find((r) => r.id === 'd'), undefined);
  assert.deepEqual(npf.rankingRows(ix, { year: 2025, kind: 0, metric: 'yield_net', order: 'asc' }).map((r) => [r.id, r.rank]), [['c', 1], ['b', 2], ['a', 2], ['x-e', 4]]);
  const b = desc.find((r) => r.id === 'b');
  near(b.share, 300 / 1000 * 100);                                  // сумма активов года = 1000 (null и 0 не мешают)
  assert.equal(desc.find((r) => r.id === 'x-e').share, null);
  assert.equal(b.prevRank, 1); assert.equal(b.rankChange, -1);      // 2024: b — 1-й, теперь 2-й
  const c = desc.find((r) => r.id === 'c');
  assert.equal(c.prevRank, 3); assert.equal(c.rankChange, -1);
  assert.equal(desc.find((r) => r.id === 'x-e').prevRank, null);
  assert.deepEqual(npf.rankingRows(ix, { year: 2025, kind: 0, metric: 'yield_net', onlyMatched: true }).map((r) => r.id), ['b', 'a', 'c']);
  assert.deepEqual(npf.rankingRows(ix, { year: 2023, kind: 0 }), []);          // года нет
  assert.equal(npf.rankingRows(ix, { year: 2024, kind: 0 })[0].prevRank, null); // предыдущего года нет
});
test('rankingRows: активы, суммы по виду и «все средства» (взвешенная смесь)', () => {
  const ix = mk([['a', { 2025: { assets: 100, reserves: 60, accum: 40, y_res_net: 10, y_res_gross: null, y_res_calc: null, y_acc_net: 5, y_acc_gross: null, y_acc_accounts: null } }],
                 ['b', { 2025: { assets: 50, reserves: null, accum: 50, y_res_net: null, y_res_gross: null, y_res_calc: null, y_acc_net: 8, y_acc_gross: null, y_acc_accounts: null } }]]);
  assert.deepEqual(npf.rankingRows(ix, { year: 2025, metric: 'assets' }).map((r) => [r.id, r.value]), [['a', 100], ['b', 50]]);
  assert.deepEqual(npf.rankingRows(ix, { year: 2025, kind: 1, metric: 'amount' }).map((r) => [r.id, r.value]), [['b', 50], ['a', 40]]);
  assert.equal(npf.rankingRows(ix, { year: 2025, kind: 'all', metric: 'amount' })[0].value, 100);
  near(npf.rankingRows(ix, { year: 2025, kind: 'all', metric: 'yield_net' }).find((r) => r.id === 'a').value, (10 * 60 + 5 * 40) / 100);
  assert.equal(npf.rankingRows(ix, { year: 2025, kind: 0, metric: 'yield_net' }).length, 1);       // у b нет резервов
  assert.equal(npf.rankingRows(ix, { year: 2025, kind: 1, metric: 'y_res_net' }).length, 1);       // сырой ключ игнорирует kind
  assert.equal(npf.rankingRows(ix, { year: 2025, metric: 'nonsense' }).length, 0);
});
test('rankingRows на реальных данных: монотонность, места, доли', () => {
  for (const year of npf.rankingYears(yix)) for (const order of ['desc', 'asc']) {
    const rows = npf.rankingRows(yix, { year, kind: 'all', metric: 'yield_net', order });
    for (let i = 1; i < rows.length; i++) {
      assert.ok(order === 'desc' ? rows[i - 1].value >= rows[i].value : rows[i - 1].value <= rows[i].value);
      assert.ok(rows[i].rank >= rows[i - 1].rank);
    }
    assert.ok(rows.length === 0 || rows[0].rank === 1);
    assert.ok(rows.every((r) => Number.isFinite(r.value) && (r.share === null || (r.share >= 0 && r.share <= 100))));
  }
  const total = npf.rankingRows(yix, { year: 2025, metric: 'assets' }).reduce((a, r) => a + r.share, 0);
  near(total, 100, 1e-9);
});
test('yieldHistory: ряд по всем годам, null — пропуски', () => {
  const h = npf.yieldHistory(yix, 'psb', 'y_res_net');
  assert.equal(h.length, 13);
  assert.deepEqual(h.slice(-2), [{ year: 2024, value: 7.93 }, { year: 2025, value: 16.82 }]);
  assert.equal(h[0].value, 8.36);   // «Гефест» 2013–2023 влит в psb (ALIASES)
  assert.ok(h.every((x) => x.value != null));
  assert.deepEqual(npf.yieldHistory(yix, 'нет такого', 'y_res_net'), []);
  assert.equal(npf.yieldHistory(yix, 'psb', 'y_acc_accounts').at(-1).value, 16.04);
});
test('fundYieldCard: последний год, место, медиана, отклонение', () => {
  const ix = mk([['a', { 2025: R(1, 1, 10) }], ['b', { 2025: R(1, 1, 20) }], ['c', { 2025: R(1, 1, 30), 2024: R(1, 1, 1) }], ['old', { 2024: R(1, 1, 4, 1, 6) }]]);
  const c = npf.fundYieldCard(ix, 'a', { minAssets: 0 });   // у синтетики активы 1 ₽ — порог карточки отключён
  assert.equal(c.year, 2025); assert.equal(c.stale, false);
  assert.deepEqual([c.res.rank, c.res.of, c.res.median, c.res.diff, c.res.net, c.res.gross, c.res.calc], [3, 3, 20, -10, 10, 11, null]);
  assert.equal(c.acc, null);
  const o = npf.fundYieldCard(ix, 'old', { minAssets: 0 });
  assert.equal(o.year, 2024); assert.equal(o.stale, true); assert.equal(o.acc.rank, 1); assert.equal(o.acc.of, 1); assert.equal(o.acc.diff, 0);
  assert.equal(npf.fundYieldCard(ix, 'zzz'), null);
  assert.equal(npf.fundYieldCard(mk([['e', { 2025: R(1, 1, null) }]]), 'e'), null);
  const p = npf.fundYieldCard(yix, 'psb');
  assert.equal(p.year, 2025); assert.equal(p.res.net, 16.82); assert.equal(p.acc.accounts, 16.04); assert.equal(p.res.calc, 15.23);
  assert.ok(p.res.rank >= 1 && p.res.rank <= p.res.of && Number.isFinite(p.res.median));
});
test('avgYield: взвешенная и простая, kind, пустые данные, деление на 0', () => {
  const ix = mk([['a', { 2025: R(1, 100, 10, 300, 4) }], ['b', { 2025: R(1, 300, 20, 100, 8) }], ['c', { 2025: R(1, 0, 30) }]]);
  const r0 = npf.avgYield(ix, { year: 2025, kind: 0 });
  near(r0.weighted, (10 * 100 + 20 * 300) / 400); near(r0.simple, 20); assert.equal(r0.n, 3);   // c без веса: в простой есть, во взвешенной нет
  near(npf.avgYield(ix, { year: 2025, kind: 1 }).weighted, (4 * 300 + 8 * 100) / 400);
  near(npf.avgYield(ix, { year: 2025, kind: 'all' }).weighted, (10 * 100 + 20 * 300 + 4 * 300 + 8 * 100) / 800);
  assert.deepEqual(npf.avgYield(ix, { year: 2030 }), { weighted: null, simple: null, n: 0, weight: 0, kindEff: 'all', partial: false });
  assert.equal(npf.avgYield(ix, { year: 2025, kind: 0, onlyMatched: true }).n, 3);
  assert.equal(npf.avgYield(mk([['z', { 2025: R(1, 0, 5) }]]), { year: 2025, kind: 0 }).weighted, null);
  const real = npf.avgYield(yix, { year: 2025, kind: 0 });
  assert.ok(real.weighted > 0 && real.weighted < 30 && real.n > 20);
});

// ---- minAssets, kindEff/partial, kind=null, склейка по prev
const S = (assets, reserves, net, accum = null, anet = null, calc = null) => ({ ...R(assets, reserves, net, accum, anet), y_res_calc: calc });
test('rankingRows: minAssets исключает малые фонды, rank после фильтра, share от всех', () => {
  const ix = mk([['big', { 2025: S(1000, 500, 10) }], ['mid', { 2025: S(900, 400, 20) }], ['tiny', { 2025: S(100, 50, 99) }]]);
  const all = npf.rankingRows(ix, { year: 2025, kind: 0, metric: 'yield_net' });
  assert.deepEqual(all.map((r) => [r.id, r.rank]), [['tiny', 1], ['mid', 2], ['big', 3]]);
  const f = npf.rankingRows(ix, { year: 2025, kind: 0, metric: 'yield_net', minAssets: 400 });   // для ПР порог — по резервам
  assert.deepEqual(f.map((r) => [r.id, r.rank]), [['mid', 1], ['big', 2]]);
  near(f[0].share, 900 / 2000 * 100);                                                           // доля — от суммы ВСЕХ фондов
  assert.deepEqual(npf.rankingRows(ix, { year: 2025, kind: 'all', metric: 'yield_net', minAssets: 500 }).map((r) => r.id), ['mid', 'big']);   // 'all' — по активам
  near(npf.avgYield(ix, { year: 2025, kind: 0, minAssets: 400 }).simple, 15);
  assert.equal(npf.avgYield(ix, { year: 2025, kind: 0, minAssets: 400 }).n, 2);
  near(npf.avgYield(ix, { year: 2025, kind: 0, minAssets: 400 }).weighted, (10 * 500 + 20 * 400) / 900);
  assert.equal(npf.avgYield(ix, { year: 2025, kind: 0, minAssets: 1e9 }).n, 0);
});
test('fundYieldCard: порог MIN_ASSETS_RANK по умолчанию, minAssets переопределяется', () => {
  assert.equal(npf.MIN_ASSETS_RANK, 100e6);
  const ix = mk([['a', { 2025: S(1e9, 5e8, 10) }], ['b', { 2025: S(1e9, 5e8, 20) }], ['t', { 2025: S(2e6, 1e6, 99) }]]);
  const c = npf.fundYieldCard(ix, 'a');
  assert.deepEqual([c.res.rank, c.res.of, c.res.median], [2, 2, 15]);
  const t = npf.fundYieldCard(ix, 't');          // сам фонд ниже порога: места нет, но п. п. к медиане считаются
  assert.deepEqual([t.res.rank, t.res.of, t.res.median, t.res.diff], [null, 2, 15, 84]);
  assert.equal(npf.fundYieldCard(ix, 'a', { minAssets: 0 }).res.of, 3);
});
test('avgYield/rankingRows: kind null = all, kindEff и partial', () => {
  const ix = mk([['a', { 2025: S(1, 100, 10, 300, 4, 7) }]]);
  assert.deepEqual(npf.avgYield(ix, { year: 2025, kind: null }), npf.avgYield(ix, { year: 2025, kind: 'all' }));
  near(npf.avgYield(ix, { year: 2025, kind: null }).weighted, (10 * 100 + 4 * 300) / 400);
  const q = (metric, kind) => { const r = npf.rankingRows(ix, { year: 2025, metric, kind })[0], a = npf.avgYield(ix, { year: 2025, metric, kind }); return [r.kindEff, r.partial, a.kindEff, a.partial]; };
  assert.deepEqual(q('yield_net', 'all'), ['all', false, 'all', false]);
  assert.deepEqual(q('yield_net', null), ['all', false, 'all', false]);
  assert.deepEqual(q('yield_net', 1), [1, false, 1, false]);
  assert.deepEqual(q('yield_calc', 'all'), ['all', true, 'all', true]);
  assert.deepEqual(q('yield_calc', 0), [0, false, 0, false]);
  assert.deepEqual(q('y_acc_net', 0), [1, false, 1, false]);   // сырая метрика: kind игнорируется
  assert.deepEqual(q('y_res_net', 'all'), [0, false, 0, false]);
  assert.deepEqual(q('assets', 'all'), [null, false, null, false]);
  assert.deepEqual(npf.metricInfo('yield_accounts', 'all'), { kindEff: 'all', partial: true });
});
test('prev: склейка ряда предшественника без пересечения лет', () => {
  const y = { built: 'x', source: 's', metrics: {}, years: [2023, 2024, 2025], funds: [
    { id: 'new', name: 'NEW', matched: true, prev: ['old'], rows: { 2025: S(1e9, 5e8, 12), 2024: S(1e9, 5e8, 11) } },
    { id: 'old', name: 'OLD', matched: false, rows: { 2024: S(1e9, 5e8, 99), 2023: S(1e9, 5e8, 8) } },
    { id: 'o', name: 'O', matched: false, rows: { 2023: S(1e9, 5e8, 1) } },
  ] };
  const ix = npf.attachYields({}, y);
  assert.deepEqual(npf.yieldHistory(ix, 'new', 'y_res_net'), [{ year: 2023, value: 8 }, { year: 2024, value: 11 }, { year: 2025, value: 12 }]);   // 2024 — свой
  assert.deepEqual(npf.yieldHistory(ix, 'old', 'y_res_net').map((x) => x.value), [8, 99, null]);   // сам предшественник не меняется
  assert.equal(npf.rankingRows(ix, { year: 2023, kind: 0 }).length, 2);                            // рейтинги — по исходным id
  // карточка: последний год у предшественника
  y.funds[0].rows = {};
  const c = npf.fundYieldCard(npf.attachYields({}, y), 'new');
  assert.equal(c.id, 'new'); assert.equal(c.year, 2024); assert.equal(c.res.net, 99); assert.equal(c.res.rank, 1);
  // цепочка и цикл не зацикливаются
  y.funds[1].prev = ['o']; y.funds[2].prev = ['new'];
  assert.equal(npf.yieldHistory(npf.attachYields({}, y), 'new', 'y_res_net')[0].value, 8);
});
