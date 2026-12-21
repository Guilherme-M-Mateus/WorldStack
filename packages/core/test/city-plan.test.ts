import { expect, it } from 'vitest';
import { catalog, categories, defaultParams, defaultSite, eras, goods, kindName, planCity, type Site } from '../src/index.js';

const plain = defaultSite();
const coast: Site = { ...plain, coast: { angle: 0, offset: .5, kind: 'sea' } };
const river: Site = { ...plain, river: { angle: 1, offset: 0, width: 20 } };

it('covers every category and refers to known goods', () => {
  expect(new Set(catalog.map(k => k.category))).toEqual(new Set(categories));
  expect(new Set(catalog.map(k => k.key)).size).toBe(catalog.length);
  for (const k of catalog) for (const good of k.goods ?? []) expect(goods.some(g => g.key === good)).toBe(true);
});

it.each([100, 1000, 5000, 20000, 100000])('plans worship, security and leisure at %i', n => {
  const plan = planCity(defaultParams(n), plain), c = plan.counts;
  expect(plan.port.kind).toBe('none');
  expect(plan.districts.docks).toBeUndefined();
  expect(c.watch).toBe(n < 500 ? 0 : Math.ceil(n / 5000));
  expect(c.watchHQ).toBe(Number(n >= 20000));
  expect(c.shrine).toBe(1);
  expect(c.parish).toBe(Math.round(n / 600));
  expect(c.greatTemple).toBe(Number(n >= 8000));
  expect(c.tavern).toBeGreaterThan(0);
  if (n >= 1000) {
    expect(c.inn).toBeGreaterThan(0);
    expect(catalog.filter(k => k.category === 'entertainment' && c[k.key]).length).toBeGreaterThanOrEqual(3);
  }
  for (const record of [plan.classes, plan.districts, plan.materials])
    expect(Object.values(record).reduce((a, b) => a + b)).toBeCloseTo(1);
});

it('scales ports, worship and goods with site and economy', () => {
  const p = defaultParams(200);
  p.economy.fishing = 10;
  expect(planCity(p, coast).port.kind).toBe('landing');
  expect(planCity(p, coast).exports).toContain('fish');
  expect(planCity(p, plain).exports).not.toContain('fish');
  p.population = 3000;
  p.economy.religion = 7;
  expect(planCity(p, plain).counts.greatTemple).toBe(1);
  p.population = 50000;
  p.economy.trade = 9;
  expect(planCity(p, river).port.kind).toBe('port');
  expect(planCity(p, coast).port.kind).toBe('deepwater');
  expect(planCity(p, coast).counts.shipyard).toBe(3);
});

it('uses era-specific names and facilities', () => {
  expect(kindName('watch', 'industrial')).toBe('Police station');
  expect(kindName('watchHQ', 'industrial')).toBe('Police headquarters');
  expect(kindName('watch', 'ancient')).not.toMatch(/police/i);
  const p = defaultParams(30000);
  expect(planCity({ ...p, era: 'ancient' }, plain).counts.factory).toBe(0);
  expect(planCity({ ...p, era: 'industrial' }, plain).counts.factory).toBeGreaterThan(0);
});

it('keeps every count monotonic through population thresholds', () => {
  for (const era of eras) for (const site of [plain, coast, river]) {
    const p = defaultParams();
    p.era = era;
    p.economy.trade = 8;
    let previous: Record<string, number> = {};
    for (const population of [50, 80, 81, 100, 499, 500, 999, 1000, 1001, 2999, 3000, 5000, 5001, 8000, 12000, 19999, 20000, 50000, 100000, 200000]) {
      const { counts } = planCity({ ...p, population }, site);
      expect(Object.keys(counts).filter(k => !(counts[k]! >= (previous[k] ?? 0)))).toEqual([]);
      previous = counts;
    }
  }
});

it('replaces whole overrides and merges individual counts', () => {
  const p = defaultParams(), plan = planCity(p, plain);
  p.overrides = { area: 42, districts: { park: 1 }, counts: { watch: 0, inn: 80 } };
  expect(planCity(p, plain)).toEqual({ ...plan, ...p.overrides, counts: { ...plan.counts, watch: 0, inn: 80 } });
});

it('resolves automatic layouts, material biases and era-appropriate defenses', () => {
  const p = defaultParams(20000);
  p.defense = 9;
  p.economy.government = 8;
  p.economy.military = 7;
  expect(planCity({ ...p, era: 'ancient' }, plain)).toMatchObject({ layout: 'castrum', wall: { kind: 'stone' } });
  expect(planCity({ ...p, era: 'renaissance' }, plain)).toMatchObject({ layout: 'radial', wall: { kind: 'bastion' } });
  expect(planCity({ ...p, era: 'industrial' }, plain).layout).toBe('grid');
  expect(planCity(p, { ...plain, relief: 2 }).layout).toBe('terraced');
  expect(planCity(p, { ...plain, biome: 'Hot desert' }).materials.mudbrick).toBeGreaterThan(.5);
  expect(planCity({ ...p, style: 'brick' }, plain).materials.brick).toBeGreaterThan(.5);
  const { wall, area } = planCity(p, plain);
  expect(wall.towers).toBe(Math.round(3.54 * Math.sqrt(area * 10000 * wall.enclose) / 60));
  expect(wall.gates).toBe(8);
});
