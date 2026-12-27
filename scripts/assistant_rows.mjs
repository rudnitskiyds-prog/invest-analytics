// Строки скринеров, отчётность эмитентов и бумаги НПФ тем же кодом, что и на сайте (web/lib/screener.js), из файлов public/data -> JSON в stdout.
// Зовёт scripts/build_assistant_kb.py: так цифры помощника совпадают с сайтом.
import { readFile } from 'node:fs/promises';
import { loadIssuersScreener } from '../web/lib/issuers.js';
import { buildIndex, fundKinds, fundView, KN, loadNpf } from '../web/lib/npf.js';
import { loadScreener } from '../web/lib/screener.js';

const base = new URL('../public/data/', import.meta.url).href;
const fetchImpl = async (url) => {
  const text = await readFile(new URL(String(url).split('?')[0]), 'utf8');
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => JSON.parse(text), text: async () => text };
};
const out = {};
for (const kind of ['stocks', 'funds', 'bonds']) {
  out[kind] = (await loadScreener(kind, { base, fetchImpl })).rows;
  if (!out[kind].length) throw new Error(`скринер ${kind} пуст`);
}
const current = await loadIssuersScreener(null, { base, fetchImpl });
out.issuers = current.rows;
out.issuer_periods = [];
for (const { key } of current.periods.slice(1)) {
  for (const r of (await loadIssuersScreener(key, { base, fetchImpl })).rows) out.issuer_periods.push({ period: key, ...r });
}
// бумаги фондов НПФ на последнюю дату раскрытия состава
const ix = buildIndex(await loadNpf({ base, fetchImpl }));
out.npf_holdings = ix.F.flatMap((f, fi) => fundKinds(ix, fi).flatMap((kind) => {
  const v = fundView(ix, { fi, kind });
  return (v.pos || []).map((p) => ({ fund: f.name, kind: KN[kind].toLowerCase(), date: v.date, cls: ix.CL[p.cls].s, isin: p.isin, issuer: p.issuer, name: p.name,
    value: p.value, share: v.cur.aum ? p.value / v.cur.aum : null }));
}));
process.stdout.write(JSON.stringify(out));
