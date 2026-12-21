import { describe, expect, it } from 'vitest';
import { buildGrid } from '../src/geo/grid.js';
import { classify } from '../src/geo/biomes.js';
import { decorate } from '../src/geo/decor.js';
import { landmarks } from '../src/geo/landmarks.js';
import { stats } from '../src/geo/stats.js';
import { H, biomeId, biomes, defaultPlane, type World } from '../src/geo/types.js';


function fixture(): World {
  const g = buildGrid(7, 10000), n = g.n;
  const w = {
    grid: g, h: new Float32Array(n), water: new Uint8Array(n), coast: new Int8Array(n),
    lat: new Float32Array(n), temp: new Float32Array(n), amp: new Float32Array(n), prec: new Float32Array(n),
    to: new Int32Array(n).fill(-1), q: new Float32Array(n), rivers: [], river: new Int32Array(n).fill(-1),
    lakes: [], lake: new Int32Array(n).fill(-1), biome: new Uint8Array(n), relief: new Uint8Array(n),
    fertility: new Uint8Array(n), fauna: new Uint8Array(n), humidity: new Uint8Array(n), rainfall: new Uint8Array(n),
    landmarks: [], icons: [], kmPerUnit: 2, table: biomes, plane: defaultPlane,
    plates: { plate: new Int32Array(n), volcanic: new Uint8Array(n), boundary: new Float32Array(n) },
  } as World;
  for (let i = 0; i < n; i++) {
    const x = g.x[i]!, y = g.y[i]!, lat = (0.5 - y / H) * 170, al = Math.abs(lat);
    const bump = 5000 * Math.exp(-(((x - 1500) ** 2 + (y - 300) ** 2) / 120 ** 2));
    w.h[i] = x < 200 ? -200 : 20 + 60 * ((i * 2654435761) % 1000) / 1000 + bump;
    w.water[i] = w.h[i]! <= 0 ? 1 : 0;
    w.lat[i] = lat;
    w.temp[i] = -20 + 47 * Math.cos((al * Math.PI) / 180) ** 1.3 - (6.5 * Math.max(0, w.h[i]!)) / 1000;
    w.amp[i] = 0.2 * al;
    w.prec[i] = 60 + 2200 * Math.exp(-((al / 12) ** 2)) + 700 * Math.exp(-(((al - 50) / 12) ** 2));
  }
  // coast distance by BFS from the shoreline
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    const land = w.water[i] === 0;
    let edge = false;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) if ((w.water[g.adj[k]!] === 0) !== land) edge = true;
    w.coast[i] = land ? 100 : -100;
    if (edge) { w.coast[i] = land ? 1 : -1; queue.push(i); }
  }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!, c = w.coast[i]!;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (Math.abs(w.coast[j]!) === 100) { w.coast[j] = c > 0 ? c + 1 : c - 1; queue.push(j); }
    }
  }
  // one river flowing west from (900, 300) to the sea, one lake
  let c = findNear(w, 900, 300);
  const cells: number[] = [];
  while (w.water[c] === 0) {
    cells.push(c);
    let best = -1;
    for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
      const j = g.adj[k]!;
      if (best < 0 || g.x[j]! < g.x[best]!) best = j;
    }
    w.to[c] = best;
    c = best;
  }
  cells.forEach((i) => { w.river[i] = 0; w.q[i] = 80; });
  w.rivers = [{ cells, order: 3, mouth: cells[cells.length - 1]! }];
  const lc = findNear(w, 1000, 800);
  w.water[lc] = 2;
  w.lake[lc] = 0;
  w.lakes = [{ cells: [lc], level: 50, outlet: -1, salty: false, dry: false }];
  w.plates.volcanic[findNear(w, 1500, 300)] = 2;
  return w;
}

function findNear(w: World, x: number, y: number) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < w.grid.n; i++) {
    const d = (w.grid.x[i]! - x) ** 2 + (w.grid.y[i]! - y) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

function nearRiver(w: World, i: number) {
  const g = w.grid;
  for (let k = g.start[i]!; k <= g.start[i + 1]! - 1; k++) if (w.river[g.adj[k]!]! >= 0) return true;
  return w.river[i]! >= 0;
}

/** Inland, low, dry-of-water land cell closest to the given latitude. */
function atLat(w: World, lat: number) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < w.grid.n; i++) {
    if (w.water[i] !== 0 || w.coast[i]! < 3 || w.h[i]! > 300 || nearRiver(w, i)) continue;
    const d = Math.abs(w.lat[i]! - lat);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

describe('terrain v2 biomes, stats, landmarks, decor', () => {
  const w = fixture();
  classify(w);
  stats(w);
  landmarks(w, 11);
  decorate(w, 11);
  const name = (i: number) => biomes[w.biome[i]!]!.name;

  it('classifies land and water', () => {
    for (let i = 0; i < w.grid.n; i++) {
      if (w.water[i] === 0) expect(w.biome[i]).toBeLessThan(biomes.length);
      else expect(w.biome[i]).toBe(255);
    }
  });

  it('follows climate', () => {
    expect(name(atLat(w, 0))).toBe('Tropical rainforest');
    expect(['Hot desert', 'Dunes']).toContain(name(atLat(w, 24)));
    expect(['Tundra', 'Glacier', 'Polar desert']).toContain(name(atLat(w, 82)));
  });

  it('marks high ground as mountains and applies overrides', () => {
    let top = 0;
    for (let i = 0; i < w.grid.n; i++) if (w.h[i]! > w.h[top]!) top = i;
    expect(w.relief[top]).toBe(2);
    const o = new Uint8Array(w.grid.n).fill(255);
    o[top] = biomeId('Steppe');
    o[0] = biomeId('Steppe');
    const copy = { ...w, biome: new Uint8Array(w.grid.n), relief: new Uint8Array(w.grid.n) } as World;
    classify(copy, o);
    expect(copy.biome[top]).toBe(biomeId('Steppe'));
    expect(copy.biome[0]).toBe(255);
  });

  it('keeps stats in 1..10', () => {
    for (let i = 0; i < w.grid.n; i++)
      for (const a of [w.fertility, w.fauna, w.humidity, w.rainfall]) {
        if (w.biome[i] === 255) expect(a[i]).toBe(0);
        else expect(a[i]).toBeGreaterThanOrEqual(1), expect(a[i]).toBeLessThanOrEqual(10);
      }
    const forest = atLat(w, 0), desert = atLat(w, 24);
    expect(w.fauna[forest]).toBeGreaterThan(w.fauna[desert]!);
    const flood = w.rivers[0]!.cells.find((i) => w.coast[i]! > 2 && w.prec[i]! < 250)!;
    expect(w.fertility[flood]).toBeGreaterThan(w.fertility[desert]!);
  });

  it('places a bounded, deterministic set of landmarks', () => {
    let land = 0;
    for (let i = 0; i < w.grid.n; i++) if (w.biome[i] !== 255) land++;
    expect(w.landmarks.length).toBeGreaterThan(0);
    expect(w.landmarks.length).toBeLessThanOrEqual(Math.max(3, Math.round(land / 2500)));
    for (const m of w.landmarks) expect(m.name.length > 0 && m.text.length > 0).toBe(true);
    const again = { ...w, landmarks: [] } as World;
    landmarks(again, 11);
    expect(again.landmarks).toEqual(w.landmarks);
  });

  it('decorates deterministically, sorted, with known icons', () => {
    expect(w.icons.length).toBeGreaterThan(0);
    const ok = new Set(['k-peaks', 'k-rocks', 'k-rocksA', 'k-mesa', 'k-volcano', 'd-hill', 'd-hills']);
    for (const b of biomes) for (const [id] of b.icons) ok.add(id);
    for (const ic of w.icons) expect(ok.has(ic.id)).toBe(true);
    for (let k = 1; k < w.icons.length; k++)
      expect(w.icons[k]!.y + w.icons[k]!.size).toBeGreaterThanOrEqual(w.icons[k - 1]!.y + w.icons[k - 1]!.size);
    const again = { ...w, icons: [] } as World;
    decorate(again, 11);
    expect(again.icons).toEqual(w.icons);
  });
});
