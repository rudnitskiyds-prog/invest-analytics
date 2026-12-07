import test from 'node:test';
import assert from 'node:assert/strict';
import { loadIndexComposition } from '../../web/lib/index-composition.js';

const FILE = { updated: 'u', source: 's', aliases: { MCFTR: 'IMOEX', BROKEN: 'NONE' }, indices: { IMOEX: { kind: 'equity' } } };
const ok = async () => ({ ok: true, json: async () => FILE });

test('состав индекса: прямой код и alias', async () => {
  assert.deepEqual(await loadIndexComposition('IMOEX', { fetchImpl: ok }),
    { code: 'IMOEX', alias: false, data: { kind: 'equity' }, updated: 'u', source: 's' });
  const a = await loadIndexComposition('MCFTR', { fetchImpl: ok });
  assert.deepEqual([a.code, a.alias], ['IMOEX', true]);
});

test('состав индекса: нет кода или файла — null', async () => {
  for (const key of ['SBER', 'BROKEN', 'toString']) assert.equal(await loadIndexComposition(key, { fetchImpl: ok }), null, key);
  assert.equal(await loadIndexComposition('IMOEX', { fetchImpl: async () => ({ ok: false, status: 404 }) }), null);
});
