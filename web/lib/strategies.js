/**
 * Преднастроенные пассивные стратегии — копия core/analytics/strategies.py
 * (составы — из каталога core/analytics/portfolios.py).
 * Меняются только вместе с Python-версией.
 *
 * Замена классов активов индексами-аналогами:
 *   акции -> MCFTR; корп. облигации -> CORP_CHAIN (RUCBITR + RUCBTRNS);
 *   гос. облигации -> RGBITR / RUGBITR1Y / RUGBITR5+ / RUGBITR10Y;
 *   золото -> GOLD_CBR; денежный рынок -> RUONIA.
 */

export const STRATEGIES = {
  'Лежебока плюс (Спирин)': {
    weights: { MCFTR: 0.30, CORP_CHAIN: 0.30, GOLD_CBR: 0.30, RUONIA: 0.10 },
    rebalance: 'A',
    note: '30% EQMX / 30% OBLG / 30% GOLD / 10% LQDT',
  },
  'Портфель 60/40': {
    weights: { MCFTR: 0.60, RGBITR: 0.40 },
    rebalance: 'A',
    note: '60% акции / 40% облигации',
  },
  'Постоянный портфель (Браун)': {
    weights: { MCFTR: 0.25, RUGBITR10Y: 0.25, GOLD_CBR: 0.25, RUONIA: 0.25 },
    rebalance: 'A',
    note: '25% акции / 25% длинные облигации / 25% золото / 25% денежный рынок',
  },
  'Всепогодный портфель (Далио)': {
    weights: { MCFTR: 0.30, RUGBITR10Y: 0.40, 'RUGBITR5+': 0.15, GOLD_CBR: 0.075, MEEUTR: 0.075 },
    rebalance: 'A',
    note: '30% акции / 40% длинные / 15% среднесрочные облигации / 7,5% золото / '
      + '7,5% сырьё -> индекс электроэнергетики полной доходности MEEUTR (замена по умолчанию, '
      + 'состав можно изменить)',
  },
  'Портфель 40/40/20': {
    weights: { MCFTR: 0.40, CORP_CHAIN: 0.40, GOLD_CBR: 0.20 },
    rebalance: 'A',
    note: '40% акции (рост + дивиденды -> MCFTR) / 40% облигации -> корп. облигации / 20% золото',
  },
  'Завещание Баффетта 90/10': {
    weights: { MCFTR: 0.90, RUGBITR1Y: 0.10 },
    rebalance: 'A',
    note: '90% акции / 10% краткосрочные гособлигации',
  },
};

export const BENCHMARKS = {
  MCFTR: 'Индекс МосБиржи полной доходности',
  RGBITR: 'Индекс гособлигаций (TR)',
  RUONIA: 'Денежный рынок (RUONIA)',
  GOLD_CBR: 'Золото (ЦБ)',
};

/** Все ключи активов, используемые стратегиями (all_asset_keys), по алфавиту. */
export function allAssetKeys() {
  const keys = new Set();
  for (const s of Object.values(STRATEGIES)) for (const k of Object.keys(s.weights)) keys.add(k);
  return [...keys].sort();
}

// класс актива портфеля: [по тикеру, подпись, код цвета]; порядок долей на кольце — CLASS_ORDER
const ASSET_CLASSES = [[/GOLD/, 'Золото', 'gold'], [/CORP|CBTR|CBITR/, 'Корп. облигации', 'corp'], [/GB/, 'Гособлигации', 'gov'],
  [/RUONIA|RUSFAR/, 'Денежный рынок', 'cash'], [/./, 'Акции', 'eq']];
const CLASS_ORDER = ['eq', 'gov', 'corp', 'gold', 'cash'];

/** Веса {тикер: доля} → доли по классам активов [{name, slug, w}]. */
export function classShares(weights) {
  const parts = new Map();
  for (const [key, w] of Object.entries(weights || {})) {
    if (!(w > 0)) continue;
    const [, name, slug] = ASSET_CLASSES.find(([re]) => re.test(key));
    parts.set(slug, { name, slug, w: w + (parts.get(slug)?.w || 0) });
  }
  return [...parts.values()].sort((a, b) => CLASS_ORDER.indexOf(a.slug) - CLASS_ORDER.indexOf(b.slug));
}
