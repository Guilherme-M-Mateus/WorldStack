import { expect, test } from 'vitest';
import { buildGrid } from '../src/geo/grid.js';
import { heightmap, plates, templates, type Template } from '../src/geo/heightmap.js';

const g = buildGrid(7, 10000);
const frac = (h: Float32Array) => h.reduce((a, v) => a + (v > 0 ? 1 : 0), 0) / h.length;
// Measured on several seeds; sparse and dense templates get their own range.
const bounds: Partial<Record<Template, [number, number]>> = {
  Archipelago: [0.08, 0.4], 'Low island': [0.02, 0.3], Atoll: [0.02, 0.3], Shattered: [0.005, 0.4],
  'High island': [0.1, 0.5], 'Volcanic island': [0.1, 0.5], Taklamakan: [0.5, 0.98],
  Mediterranean: [0.3, 0.85], Isthmus: [0.3, 0.85], Pangea: [0.3, 0.85], Fractious: [0.3, 0.85],
};
const big: Template[] = ['Continents', 'Pangea', 'Mediterranean', 'Peninsula', 'Isthmus', 'Old world', 'Fractious', 'Taklamakan'];
const runs = new Map(templates.map((t) => [t, heightmap(g, 1, t, 50)]));

test('land share, relief and ocean depth per template', () => {
  for (const [t, { h }] of runs) {
    const [lo, hi] = bounds[t] ?? [0.15, 0.75];
    expect(frac(h), t).toBeGreaterThanOrEqual(lo);
    expect(frac(h), t).toBeLessThanOrEqual(hi);
    const top = h.reduce((a, v) => Math.max(a, v), -1e9);
    expect(top, t).toBeGreaterThanOrEqual(big.includes(t) ? 2500 : 300);
    expect(top, t).toBeLessThanOrEqual(8800);
    expect(h.reduce((a, v) => Math.min(a, v), 1e9), t).toBeLessThan(-3000);
  }
});

test('deterministic, plates cover every cell with 8-14 ids and match plates()', () => {
  const a = heightmap(g, 1, 'Continents', 50), b = runs.get('Continents')!;
  expect(a.h).toEqual(b.h);
  expect(a.plates.plate).toEqual(b.plates.plate);
  expect(Math.min(...a.plates.plate)).toBeGreaterThanOrEqual(0);
  const ids = new Set(a.plates.plate);
  expect(ids.size).toBeGreaterThanOrEqual(8);
  expect(ids.size).toBeLessThanOrEqual(14);
  expect(plates(g, 1, a.h).plate.length).toBe(g.n);
  expect(plates(g, 1, a.h)).toEqual(plates(g, 1, a.h));
});

test('higher sea level means less land', () => {
  expect(frac(heightmap(g, 1, 'Continents', 70).h)).toBeLessThan(frac(heightmap(g, 1, 'Continents', 30).h));
});

test('timing at 40000 cells', () => {
  const big = buildGrid(7, 40000), t0 = performance.now();
  heightmap(big, 1, 'Continents', 50);
  console.log('heightmap 40000 cells ms', Math.round(performance.now() - t0));
});
