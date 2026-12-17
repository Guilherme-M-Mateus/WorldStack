import { expect, test } from 'vitest';
import { oceanMask } from '../src/geo/climate.js';
import { buildGrid } from '../src/geo/grid.js';
import { erode, fill, hydrology } from '../src/geo/hydrology.js';
import { H, W, type Grid } from '../src/geo/types.js';

const KM = 2.5;
/** Dome continent with ridges, bumps and pits (smooth sines plus a hash), ocean around. */
function continent(g: Grid) {
  const h = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) {
    const x = g.x[i]!, y = g.y[i]!, r2 = ((x - W / 2) / 800) ** 2 + ((y - H / 2) / 420) ** 2;
    const bump = 250 * Math.sin(x * 0.021) * Math.cos(y * 0.027) + 120 * Math.sin(x * 0.07 + y * 0.05) + 90 * Math.sin(x * 0.19 - y * 0.13) * Math.cos(y * 0.23) + 60 * Math.sin(x * 0.011 + 2) * Math.sin(y * 0.013 + 1);
    const noise = (Math.sin(i * 12.9898) * 43758.5453) % 1;
    h[i] = 2200 * (1 - r2) + bump + 25 * noise - 100;
  }
  return h;
}
const climateOf = (h: Float32Array, p: number) => ({
  temp: Float32Array.from(h, (v) => 15 - (6.5 * Math.max(v, 0)) / 1000),
  prec: new Float32Array(h.length).fill(p),
});
const setup = (cells: number, p = 1200) => {
  const g = buildGrid(3, cells), h = continent(g), { temp, prec } = climateOf(h, p), { water } = oceanMask(g, h);
  return { g, h, temp, prec, water };
};

test('rivers descend strictly on the filled surface and end in sea, lake, edge or another river', () => {
  const { g, h, temp, prec, water } = setup(10000);
  const r = hydrology(g, h, water, temp, prec, KM), { w } = fill(g, h, water);
  expect(r.rivers.length).toBeGreaterThan(3);
  for (const rv of r.rivers) {
    for (let k = 0; k + 1 < rv.cells.length; k++) expect(w[rv.cells[k]!]).toBeGreaterThan(w[rv.cells[k + 1]!]!);
    expect(rv.cells.every((c) => r.water[c] === 0)).toBe(true);
    const m = rv.mouth;
    expect(m === -1 || r.water[m!] !== 0 || r.lake[m!]! >= 0 || r.river[m!]! >= 0).toBe(true);
    expect(rv.order).toBeGreaterThanOrEqual(1);
  }
  const land = water.reduce((s, v) => s + (v === 1 ? 0 : 1), 0), share = r.river.filter((v) => v >= 0).length / land;
  console.log('river share', share.toFixed(3), 'qMin', r.qMin.toFixed(1), 'rivers', r.rivers.length, 'lakes', r.lakes.length);
  expect(share).toBeGreaterThan(0.02);
  expect(share).toBeLessThan(0.05);
});

test('tributaries end at the confluence and the trunk gets a higher Strahler order', () => {
  const g = buildGrid(9, 10000), h = new Float32Array(g.n), cy = H / 2;
  const seg = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) => {
    const t = Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2)));
    return Math.hypot(x - x0 - t * (x1 - x0), y - y0 - t * (y1 - y0));
  };
  for (let i = 0; i < g.n; i++) {
    const x = g.x[i]!, y = g.y[i]!;
    const d = Math.min(seg(x, y, 200, cy - 300, 1000, cy), seg(x, y, 200, cy + 300, 1000, cy), seg(x, y, 1000, cy, 1800, cy));
    h[i] = x > 1800 || x < 100 || y < 100 || y > H - 100 ? -50 : 30 + 0.3 * (1800 - x) + 0.5 * d + 0.3 * Math.sin(i);
  }
  const { water } = oceanMask(g, h), r = hydrology(g, h, water, new Float32Array(g.n).fill(15), new Float32Array(g.n).fill(2500), KM);
  expect(Math.max(...r.rivers.map((v) => v.order))).toBeGreaterThanOrEqual(2);
  const trib = r.rivers.find((v) => v.mouth >= 0 && r.river[v.mouth]! >= 0 && r.rivers[r.river[v.mouth]!] !== v);
  expect(trib).toBeDefined();
  expect(trib!.cells[trib!.cells.length - 1]).toBe(trib!.mouth);
});

test('discharge never decreases downstream outside lakes and closed basins', () => {
  const { g, h, temp, prec, water } = setup(10000);
  const r = hydrology(g, h, water, temp, prec, KM), { w } = fill(g, h, water);
  let checked = 0;
  for (let i = 0; i < g.n; i++) {
    const t = r.to[i]!;
    if (t < 0 || r.water[i] !== 0 || r.water[t] !== 0 || w[i]! - h[i]! > 0.5 || w[t]! - h[t]! > 0.5) continue;
    expect(r.q[t]).toBeGreaterThanOrEqual(r.q[i]!);
    checked++;
  }
  expect(checked).toBeGreaterThan(1000);
});

test('every lake drains or is closed; input is untouched; result is deterministic', () => {
  const { g, h, temp, prec, water } = setup(10000);
  const copy = Float32Array.from(h), a = hydrology(g, h, water, temp, prec, KM), b = hydrology(g, h, water, temp, prec, KM);
  expect(h).toEqual(copy);
  expect(a.q).toEqual(b.q);
  expect(a.rivers).toEqual(b.rivers);
  expect(a.lakes).toEqual(b.lakes);
  expect(a.lakes.length).toBeGreaterThan(0);
  for (const l of a.lakes) expect(l.outlet >= 0 || l.salty || l.dry).toBe(true);
});

/** Land dome with a bowl in the middle, ocean around: the bowl is a closed basin. */
function bowl(p: number, t: number) {
  const g = buildGrid(5, 10000), h = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) {
    const d = Math.hypot(g.x[i]! - W / 2, g.y[i]! - H / 2);
    h[i] = d > 460 ? -100 : 1200 - 0.8 * d - 700 * Math.exp(-((d / 120) ** 2));
  }
  const { water } = oceanMask(g, h);
  return { g, r: hydrology(g, h, water, new Float32Array(g.n).fill(t), new Float32Array(g.n).fill(p), 2) };
}

test('a humid closed basin overflows through an outlet; an arid one dries into a salt lake', () => {
  const humid = bowl(1800, 12), arid = bowl(60, 28);
  const hl = humid.r.lakes.find((l) => l.cells.length > 3)!;
  expect(hl.outlet).toBeGreaterThanOrEqual(0);
  expect(hl.salty).toBe(false);
  expect(humid.r.water[hl.cells[0]!]).toBe(2);
  const al = arid.r.lakes.find((l) => l.salty)!;
  expect(al).toBeDefined();
  expect(al.outlet).toBe(-1);
  expect(al.dry).toBe(true);
  expect(arid.r.water[al.cells[0]!]).toBe(0);
});

test('erosion keeps coastlines and plausible peaks', () => {
  const g = buildGrid(3, 10000), h = continent(g), before = Float32Array.from(h);
  erode(g, h);
  for (let i = 0; i < g.n; i++) expect(h[i]! > 0).toBe(before[i]! > 0);
  expect(Math.max(...h)).toBeGreaterThan(0.85 * Math.max(...before));
  expect(h.some((v, i) => v < before[i]! - 5)).toBe(true);
});

test('40000 cells run quickly', () => {
  const { g, h, temp, prec, water } = setup(40000);
  const t0 = performance.now();
  erode(g, h);
  const r = hydrology(g, h, water, temp, prec, KM / 2);
  const ms = performance.now() - t0;
  console.log('erode+hydrology 40000 cells', Math.round(ms), 'ms, rivers', r.rivers.length);
  expect(ms).toBeLessThan(3000);
});
