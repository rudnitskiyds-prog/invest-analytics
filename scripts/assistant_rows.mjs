// Строки скринеров тем же кодом, что и на сайте (web/lib/screener.js), из файлов public/data -> JSON в stdout.
// Зовёт scripts/build_assistant_kb.py: так цифры помощника совпадают с сайтом.
import { readFile } from 'node:fs/promises';
import { loadIssuersScreener } from '../web/lib/issuers.js';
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
out.issuers = (await loadIssuersScreener(null, { base, fetchImpl })).rows;
process.stdout.write(JSON.stringify(out));
