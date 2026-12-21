import { rng } from '../geo/types.js';
import { catalog } from './catalog.js';
import { economies, eras, tiers, type CityParams, type CityPlan, type Port, type Site, type Wall } from './types.js';

export function defaultParams(population = 2000): CityParams {
  return { population, era: 'medieval', wealth: 5, defense: 4, layout: 'auto', style: 'auto', notables: 24, overrides: {},
    economy: { farming: 5, fishing: 3, mining: 3, crafts: 3, trade: 4, religion: 3, military: 3, government: 3, learning: 3 } };
}

function portFor({ population: n, economy: e }: CityParams, site: Site): Port {
  if (!site.coast && !site.river || !e.trade && !e.fishing && !e.military)
    return { kind: 'none', piers: 0, quay: 0, shipyards: 0, lighthouse: false };
  const sea = site.coast?.kind === 'sea';
  const kind = n < 500 ? 'landing' : sea && e.military >= 8 ? 'naval'
    : n < 3000 || e.trade < 3 ? 'harbour' : sea && n >= 20000 && e.trade >= 5 ? 'deepwater' : 'port';
  const large = kind === 'naval' || kind === 'deepwater';
  return { kind, piers: kind === 'landing' ? 1 : site.coast ? Math.min(6, Math.ceil(n / 5500)) : Math.min(3, Math.ceil(n / 15000)), quay: kind === 'landing' ? 0 : Math.round(n * .05),
    shipyards: (large || kind === 'port') && Math.max(e.trade, e.military) >= 5 ? Math.min(3, Math.ceil(n / 5000)) : 0,
    lighthouse: large };
}

function walls({ population: n, wealth, defense, era }: CityParams): Wall['kind'] {
  if (defense < 8 && (n < 2500 || defense < 3 || defense + wealth < 8)) return 'none';
  if (n < 1000 || wealth < 3) return 'palisade';
  if (wealth < 5) return 'earthwork';
  if (era === 'renaissance' || era === 'industrial') return 'bastion';
  return era === 'medieval' && defense >= 8 && n >= 8000 ? 'concentric' : 'stone';
}

function fortifications(kind: Wall['kind'], n: number, area: number): Wall {
  if (kind === 'none') return { kind, material: 'timber', height: 0, towers: 0, gates: 0, enclose: 0 };
  const enclose = .4 + .6 * Math.min(1, 3000 / n);
  const gates = n <= 3000 ? (n < 1500 ? 2 : 3) : n <= 10000 ? 4 : n <= 30000 ? (n < 20000 ? 6 : 8) : Math.min(12, 8 + Math.floor(n / 20000));
  return { kind, gates, enclose, towers: Math.round(3.54 * Math.sqrt(area * 10000 * enclose) / 60),
    height: { palisade: 4, earthwork: 5, bastion: 7, stone: 9, concentric: 12 }[kind],
    material: kind === 'palisade' || kind === 'earthwork' ? 'timber' : kind === 'bastion' ? 'brick' : 'stone' };
}

function buildings(p: CityParams, site: Site, port: Port) {
  const { population: n, era, economy: e, wealth, defense } = p;
  const wet = !!(site.river || site.coast), mining = site.relief >= 1 || e.mining >= 6;
  const harbour = port.kind !== 'none' && port.kind !== 'landing', commercial = harbour && port.kind !== 'harbour';
  const wind = !site.river && era !== 'ancient';
  const rules: Record<string, number> = {
    one: 1, watch: Math.ceil(n / 5000), parish: n >= 500 ? Math.round(n / 600) : 0,
    greatTemple: Number(n >= 8000 || n >= 3000 && e.religion >= 7),
    market: Math.ceil(n / 10000), university: Number(n >= 12000 || n >= 2000 && e.learning >= 7),
    capital: Number(n >= 20000 || e.government >= 8), government: Number(e.government >= 7),
    fortress: Number(Math.max(e.military, e.government, defense) >= 7),
    aqueduct: Number(n >= 10000 && !site.river), mill: Math.ceil(Math.min(n, 1000) / 500 + Math.max(0, n - 1000) / 2000),
    fishMarket: wet && e.fishing ? Math.ceil(n * e.fishing / 50000) : 0,
    warehouse: harbour ? Math.ceil(n / 1500 * (1 + .4 * Math.max(0, e.trade - 5))) : 0,
    commercial: Number(commercial), harbour: Number(harbour), shipyard: port.shipyards, lighthouse: Number(port.lighthouse),
  };
  const counts: Record<string, number> = {};
  // Keep the draw independent of population, thresholds and catalog order.
  for (const k of catalog) {
    const { key } = k;
    if (key === 'house') continue;
    counts[key] = 0;
    if (!k.eras.includes(era) || n < (k.min ?? 0) || (!mining && ['mine', 'quarry'].includes(key))
      || (!wet && key === 'fishmonger') || (k.rule === 'mill' && wind !== (key === 'windmill'))) continue;
    if (k.rule) {
      counts[key] = rules[k.rule]!;
      continue;
    }
    let factor = 1;
    for (const sector of economies) {
      if (sector === 'fishing' && !wet) continue;
      factor += Math.max(0, e[sector] - 5) * (k.economy?.[sector] ?? 0);
    }
    if (commercial && ['inn', 'tavern', 'fishmonger', 'ropemaker', 'chandler', 'cooper', 'brothel', 'gamblingDen'].includes(key))
      factor *= key === 'ropemaker' ? 4 : 2;
    if (['jeweler', 'furrier', 'spiceMerchant'].includes(key)) factor *= wealth / 5;
    if (k.category === 'military') factor += Math.max(0, defense - 5) * .3;
    const seed = [...key].reduce((s, c) => Math.imul(s, 31) + c.charCodeAt(0), eras.indexOf(era));
    const minimum = (key === 'tavern' && n > 80) || (key === 'inn' && n >= 1000) ||
      ['chapel', 'marketHall', 'theatre', 'amphitheatre', 'stage'].includes(key);
    counts[key] = Math.max(minimum ? 1 : 0, Math.floor(n * factor / k.support! + rng(seed)()));
  }
  return counts;
}

function shares<K extends string>(weights: Record<K, number>) {
  const keys = Object.keys(weights) as K[];
  const sum = keys.reduce((s, k) => s + weights[k], 0);
  return Object.fromEntries(keys.filter(k => weights[k]).map(k => [k, weights[k] / sum])) as Record<K, number>;
}

function commerce(e: CityParams['economy'], site: Site) {
  const exports: string[] = [], imports: string[] = [];
  function sector(level: number, ...items: string[]) {
    if (level >= 5) exports.push(...items);
    else if (level <= 3) imports.push(...items);
  }
  sector(e.farming, 'grain', 'wool', 'cheese');
  if (site.coast || site.river) sector(e.fishing, 'fish', 'oil');
  if (site.relief || e.mining >= 6) sector(e.mining, 'ore', 'stone', 'iron', 'silver');
  if (/forest|Mangrove/.test(site.biome)) exports.push('timber');
  sector(e.trade, 'spices', 'wine', 'salt');
  sector(e.crafts, 'cloth', 'pottery', 'leather', 'glass');
  sector(e.military, 'arms', 'horses');
  sector(e.religion, 'candles', 'relics');
  sector(e.learning, 'books');
  return { exports, imports };
}

export function planCity(p: CityParams, site: Site): CityPlan {
  const { population: n, economy: e, wealth, era, defense, overrides } = p;
  const tier = tiers[[30, 80, 999, 2999, 4999, 7999, 11999, 99999, Infinity].findIndex(max => n <= max)]!;
  const kind = walls(p), port = portFor(p, site);
  const area = .12 * n ** .714 * (kind !== 'none' && n >= 8000 ? .85 : 1) * (era === 'industrial' || wealth >= 8 ? 1.3 : 1);
  const householdSize = n <= 30 || n >= 12000 ? 5.5 : n < 1000 ? 5 : 4.75;
  const shift = wealth - 5 + (era === 'industrial' ? .5 : 0);
  const classes = shares({ destitute: 7 - shift, poor: 47 - 2 * shift, middling: 34 + 1.5 * shift,
    wealthy: 10 + 1.3 * shift, noble: 2 + .2 * shift });
  const districts = shares({ farm: (n < 1000 ? 40 : 2) + e.farming, market: 3 + e.trade, craft: e.crafts * 2,
    industry: e.crafts + e.mining, docks: port.kind === 'none' ? 0 : e.trade + e.fishing + 2,
    temple: e.religion, citadel: Math.max(0, e.military + e.government + defense - 9), government: e.government,
    rich: classes.wealthy * 100, middle: classes.middling * 100, poor: classes.poor * 100, slum: classes.destitute * 100, park: wealth, cemetery: 2 });
  const bias = p.style !== 'auto' ? p.style : era === 'industrial' ? 'brick' : site.relief === 2 || site.biome === 'Alpine' ? 'stone'
    : /desert|Dunes/.test(site.biome) ? 'mudbrick' : /forest|Mangrove/.test(site.biome) ? 'timber'
    : wealth >= 8 || era === 'ancient' ? 'stone' : era === 'renaissance' ? 'brick' : 'timber';
  const materials = shares({ thatch: 11 - wealth, wattle: 11 - wealth, marble: Math.max(0, wealth - 7), [bias]: 20 + wealth });
  const layout = p.layout !== 'auto' ? p.layout : n < 300 ? 'linear' : site.relief === 2 ? 'terraced'
    : era === 'ancient' && e.military >= 6 ? 'castrum' : era === 'renaissance' && e.government >= 8 ? 'radial'
    : era === 'industrial' || era === 'renaissance' && e.government >= 6 ? 'grid' : 'organic';
  return { tier, area, density: n / area, householdSize, households: Math.round(n / householdSize), classes, districts,
    wall: fortifications(kind, n, area), port, ...commerce(e, site), materials, layout, ...overrides,
    counts: { ...buildings(p, site, port), ...overrides.counts } };
}
