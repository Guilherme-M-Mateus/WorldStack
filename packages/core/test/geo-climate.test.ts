import { expect, test } from 'vitest';
import { climate, kmPerUnit, latitudes, oceanMask } from '../src/geo/climate.js';
import { buildGrid } from '../src/geo/grid.js';
import { defaultClimate } from '../src/geo/types.js';

const g = buildGrid(7, 10000);
const mean = (a: Float32Array, pick: (i: number) => boolean) => {
  let s = 0, c = 0;
  for (let i = 0; i < g.n; i++) if (pick(i)) { s += a[i]!; c++; }
  return s / c;
};
/** Land block x0..x1, y0..y1 at height f(x, y); ocean elsewhere. */
const block = (x0: number, x1: number, y0: number, y1: number, f: (x: number, y: number) => number) => {
  const h = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) h[i] = g.x[i]! > x0 && g.x[i]! < x1 && g.y[i]! > y0 && g.y[i]! < y1 ? f(g.x[i]!, g.y[i]!) : -200;
  return h;
};
const run = (h: Float32Array, north: number, south: number, c = defaultClimate) => {
  const { water, coast } = oceanMask(g, h), lat = latitudes(g, north, south), km = kmPerUnit(north, south);
  return { water, coast, lat, ...climate(g, h, water, coast, lat, km, c) };
};

test('ocean mask: edge-connected sea only, coast distances signed', () => {
  const h = block(300, 1700, 200, 800, () => 100);
  for (let i = 0; i < g.n; i++) if (Math.hypot(g.x[i]! - 1000, g.y[i]! - 500) < 40) h[i] = -50; // inland lake bed
  const { water, coast } = oceanMask(g, h);
  const inland = g.n && [...Array(g.n).keys()].find((i) => Math.hypot(g.x[i]! - 1000, g.y[i]! - 500) < 20)!;
  expect(water[inland]).toBe(0);
  expect(coast[inland]).toBeGreaterThan(0);
  expect(water[0]).toBe(1);
  expect(coast[0]).toBeLessThan(0);
  expect(Math.max(...coast)).toBeLessThanOrEqual(127);
});

test('equator is warmer than 60°, and temperature falls 6.5 °C per km of height', () => {
  const lo = run(block(200, 1850, 40, 980, () => 100), 70, -70), hi = run(block(200, 1850, 40, 980, () => 1100), 70, -70);
  const land = (i: number) => lo.water[i] === 0 && lo.coast[i]! > 3;
  expect(mean(lo.temp, (i) => land(i) && Math.abs(lo.lat[i]!) < 8)).toBeGreaterThan(mean(lo.temp, (i) => land(i) && Math.abs(lo.lat[i]!) > 55) + 20);
  // poleward of the subtropical deserts, whose dryness warming depends on rain the height changes
  const drop = mean(lo.temp, (i) => land(i) && Math.abs(lo.lat[i]!) > 48) - mean(hi.temp, (i) => land(i) && Math.abs(lo.lat[i]!) > 48);
  expect(drop).toBeCloseTo(6.5, 1);
  expect(mean(lo.amp, (i) => land(i) && Math.abs(lo.lat[i]!) > 50)).toBeGreaterThan(mean(lo.amp, (i) => lo.water[i] === 1 && Math.abs(lo.lat[i]!) > 50));
});

test('dry subtropical land runs ~5 °C hotter than wet land at the same latitude', () => {
  const h = block(200, 1850, 40, 980, () => 100);
  const wet = run(h, 30, 10, { temperature: 0, humidity: 100 }), dry = run(h, 30, 10, { temperature: 0, humidity: -100 });
  const inland = (i: number) => wet.water[i] === 0 && wet.coast[i]! > 3;
  expect(mean(dry.temp, inland) - mean(wet.temp, inland)).toBeGreaterThan(4);
  expect(mean(dry.temp, inland)).toBeGreaterThan(25);
});

test('a north-south ridge at 45°N dries its east (lee) side', () => {
  const h = block(500, 1800, 100, 924, (x) => 300 + 2700 * Math.max(0, 1 - Math.abs(x - 1030) / 100));
  const r = run(h, 60, 30);
  const band = (x0: number, x1: number) => (i: number) => g.x[i]! > x0 && g.x[i]! < x1 && g.y[i]! > 400 && g.y[i]! < 620 && r.water[i] === 0;
  const wind = mean(r.prec, band(880, 1010)), lee = mean(r.prec, band(1060, 1200));
  expect(wind).toBeGreaterThan(2 * lee);
});

test('subtropical continental interior is drier than the trade-wind (east) coast', () => {
  const r = run(block(150, 1900, 40, 980, () => 200), 35, 15);
  const row = (x0: number, x1: number) => (i: number) => g.x[i]! > x0 && g.x[i]! < x1 && g.y[i]! > 400 && g.y[i]! < 620;
  expect(mean(r.prec, row(850, 1150))).toBeLessThan(0.8 * mean(r.prec, row(1780, 1880)));
});

test('humidity scales rain, output is bounded and deterministic', () => {
  const h = block(300, 1800, 100, 924, () => 200);
  const a = run(h, 60, 30), b = run(h, 60, 30, { temperature: 0, humidity: 50 }), c = run(h, 60, 30);
  expect(c.prec).toEqual(a.prec);
  expect(mean(b.prec, (i) => a.water[i] === 0)).toBeCloseTo(1.5 * mean(a.prec, (i) => a.water[i] === 0), 0);
  expect(Math.min(...a.prec)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...a.prec)).toBeLessThanOrEqual(12000);
});

