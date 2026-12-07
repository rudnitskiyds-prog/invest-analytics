/** Состав индексов Мосбиржи (public/data/index_composition.json, web/CONTRACT.md): только загрузка. */
import { getCached, DEFAULT_DATA_BASE } from './data.js';

/**
 * @param {string} key — код на сайте или код индекса (MCFTR -> IMOEX по aliases)
 * @returns {Promise<{code, alias: boolean, data, updated, source}|null>} null — нет состава или файла
 */
export async function loadIndexComposition(key, { base = DEFAULT_DATA_BASE, fetchImpl } = {}) {
  let file;
  try {
    file = await getCached(`${base.replace(/\/?$/, '/')}index_composition.json`, fetchImpl, 'json', 2);
  } catch {
    return null;
  }
  const alias = Object.hasOwn(file?.aliases ?? {}, key);
  const code = alias ? file.aliases[key] : key;
  if (!Object.hasOwn(file?.indices ?? {}, code)) return null;
  return { code, alias, data: file.indices[code], updated: file.updated, source: file.source };
}
