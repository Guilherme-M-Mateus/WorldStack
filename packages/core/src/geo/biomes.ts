import { biomeId, biomes, type World } from './types.js';

const id = {
  glacier: biomeId('Glacier'), polar: biomeId('Polar desert'), tundra: biomeId('Tundra'), alpine: biomeId('Alpine'),
  boreal: biomeId('Boreal forest'), conifer: biomeId('Temperate coniferous forest'),
  decid: biomeId('Temperate deciduous forest'), tempRain: biomeId('Temperate rainforest'),
  medit: biomeId('Mediterranean scrub'), grass: biomeId('Grassland'), steppe: biomeId('Steppe'),
  cold: biomeId('Cold desert'), hot: biomeId('Hot desert'), dunes: biomeId('Dunes'), savanna: biomeId('Savanna'),
  dryForest: biomeId('Tropical dry forest'), rain: biomeId('Tropical rainforest'), cloud: biomeId('Cloud forest'),
  mangrove: biomeId('Mangrove'), wetland: biomeId('Wetland'), bog: biomeId('Bog'), beach: biomeId('Beach'),
  rocky: biomeId('Rocky coast'), salt: biomeId('Salt flat'),
};
export const biomeIds = id;

/** Cheap seeded per-cell hash in [0, 1). */
export function hash(i: number, seed: number) {
  let t = Math.imul(i ^ seed, 0x9e3779b1);
  t = Math.imul(t ^ (t >>> 15), 0x85ebca6b);
  t ^= t >>> 13;
  return (t >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1) at feature size `scale` world units. */
export function valueNoise(x: number, y: number, scale: number, seed: number) {
  const fx = x / scale, fy = y / scale, ix = Math.floor(fx), iy = Math.floor(fy);
  const sx = (fx - ix) ** 2 * (3 - 2 * (fx - ix)), sy = (fy - iy) ** 2 * (3 - 2 * (fy - iy));
  const v = (a: number, b: number) => hash(Math.imul(a, 73856093) ^ Math.imul(b, 19349663), seed);
  const top = v(ix, iy) * (1 - sx) + v(ix + 1, iy) * sx, bot = v(ix, iy + 1) * (1 - sx) + v(ix + 1, iy + 1) * sx;
  return top * (1 - sy) + bot * sy;
}

/** Dry lake beds count as land (salt flats). */
export const isLand = (w: World, i: number) => {
  if (w.water[i] === 0) return true;
  const l = w.lake[i]!;
  return l >= 0 && w.lakes[l]!.dry;
};

/** Steepest slope to a land neighbour, degrees. */
export function slopeDeg(w: World, i: number) {
  const g = w.grid;
  let best = 0;
  for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
    const j = g.adj[k]!;
    if (!isLand(w, j)) continue;
    const run = Math.hypot(g.x[j]! - g.x[i]!, g.y[j]! - g.y[i]!) * w.kmPerUnit * 1000;
    best = Math.max(best, Math.abs(w.h[i]! - w.h[j]!) / run);
  }
  return (Math.atan(best) * 180) / Math.PI;
}

/** Elevation range over the cell, its neighbours and theirs (land only), metres. */
export function localRange(w: World, i: number) {
  const g = w.grid;
  let lo = w.h[i]!, hi = lo;
  for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
    const j = g.adj[k]!;
    for (let m = g.start[j]!, e = g.start[j + 1]!; m <= e; m++) {
      const c = m === e ? j : g.adj[m]!;
      if (!isLand(w, c)) continue;
      const v = w.h[c]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return hi - lo;
}

/** E11 (Kapos), rescaled: its classes use a 7 km window and ours spans hundreds of km, where
 * almost all land shows a few hundred metres of range. 0 plain, 1 hill, 2 mountain. */
function reliefOf(h: number, slope: number, ler: number) {
  if (h > 2200 || (h > 1300 && (ler > 1200 || slope >= 2))) return 2;
  if (h > 900 || (h > 350 && ler > 500)) return 1;
  return 0;
}

function near(w: World, i: number, hops: number, test: (j: number) => boolean): boolean {
  if (test(i)) return true;
  if (hops === 0) return false;
  const g = w.grid;
  for (let k = g.start[i]!; k < g.start[i + 1]!; k++) if (near(w, g.adj[k]!, hops - 1, test)) return true;
  return false;
}

/** Ocean within a few steps to the west (mid-latitude west coasts get winter rain). */
function westOcean(w: World, i: number) {
  const g = w.grid;
  let c = i;
  for (let step = 0; step < 8; step++) {
    let next = -1, cost = Infinity;
    for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
      const j = g.adj[k]!, dx = g.x[c]! - g.x[j]!;
      if (dx <= g.spacing * 0.3) continue;
      const d = Math.abs(g.y[j]! - g.y[c]!) - dx;
      if (d < cost) { cost = d; next = j; }
    }
    if (next < 0) return false;
    if (w.water[next] === 1) return true;
    c = next;
  }
  return false;
}

const SEED = 0x51ed;

export function classify(w: World, overrides?: Uint8Array): void {
  const g = w.grid, n = g.n;
  for (let i = 0; i < n; i++) {
    if (!isLand(w, i)) {
      w.biome[i] = 255;
      w.relief[i] = 0;
      continue;
    }
    const slope = slopeDeg(w, i);
    const relief = (w.relief[i] = reliefOf(w.h[i]!, slope, localRange(w, i)));
    w.biome[i] = pickBiome(w, i, slope, relief);
  }
  smooth(w);
  const custom = w.plane.custom, inside = (v: number, r?: [number, number]) => !r || (v >= r[0] && v <= r[1]);
  if (custom.length)
    for (let i = 0; i < n; i++) {
      const b = w.biome[i]!;
      if (b === 255) continue;
      for (let k = custom.length - 1; k >= 0; k--) {
        const c = custom[k]!;
        if ((!c.replaces?.length || c.replaces.includes(b)) && inside(w.temp[i]!, c.temp) && inside(w.prec[i]!, c.rain) && inside(w.h[i]!, c.height)) {
          w.biome[i] = biomes.length + k;
          break;
        }
      }
    }
  if (overrides)
    for (let i = 0; i < n; i++) if (w.biome[i] !== 255 && overrides[i] !== 255 && overrides[i]! < w.table.length) w.biome[i] = overrides[i]!;
}

function pickBiome(w: World, i: number, slope: number, relief: number) {
  const g = w.grid, T = w.temp[i]!, P = w.prec[i]!, h = w.h[i]!, lat = Math.abs(w.lat[i]!);
  const Tw = T + w.amp[i]!, rnd = hash(i, SEED);
  if (Tw < 0) return P > 100 ? id.glacier : id.polar;
  // alpine: too cold only because of altitude (warm at sea level), i.e. above the treeline (Tw ~ 10 C)
  if (Tw < 10 && Tw + 6.5 * (h / 1000) >= 10) return id.alpine;
  if (w.water[i] !== 0) return id.salt;

  if (w.coast[i] === 1 && near(w, i, 1, (j) => w.water[j] === 1)) {
    if (slope > 8 || relief === 2) return id.rocky;
    if (lat < 30 && T >= 18 && P > 1000 && slope < 2 && h < 30 && near(w, i, 2, (j) => w.river[j]! >= 0))
      return id.mangrove;
    if (slope < 3 && Tw >= 5 && h < 120 && rnd >= 0.75) return id.beach; // sandy stretches, not every coast
  }

  const pet = Math.max(100, 300 + 25 * T + 0.05 * T ** 3), ai = P / pet;
  const wet = near(w, i, 1, (j) => w.river[j]! >= 0 || w.water[j] === 2);
  if (wet && slope < 0.4 && relief === 0 && ai > 1 && rnd >= 0.35) return T < 8 ? id.bog : id.wetland;
  if (T < 8 && lat >= 50 && lat <= 70 && ai > 1.2 && slope < 0.3 && hash(i, SEED + 1) < 0.25) return id.bog;
  if (Tw < 10) return id.tundra;

  const winterRain = lat >= 30 && lat <= 45 && westOcean(w, i);
  const summerRain = lat < 25 ? 280 : lat < 45 ? 140 : 280;
  const pth = Math.max(100, 20 * T + 140 + (winterRain ? 0 : summerRain));
  if (P < 0.5 * pth) {
    if (T < 18) return id.cold;
    return slope < 0.6 && valueNoise(g.x[i]!, g.y[i]!, 90, SEED) > 0.6 ? id.dunes : id.hot;
  }
  if (winterRain && T >= 10 && T < 20 && P >= 400 && P <= 900) return id.medit;
  if (P < pth) return T >= 20 && lat < 30 ? id.savanna : id.steppe;

  if (lat < 30 && h >= 1000 && h <= 3500 && P > 2000 && T >= 8 && T < 20) return id.cloud;
  if (T >= 20) return P >= 1800 ? id.rain : P >= 1300 ? id.dryForest : id.savanna;
  if (lat >= 40 && lat <= 60 && P > 1800 && T >= 6 && T <= 16) return id.tempRain;
  if (T < 3) return id.boreal;
  if (T < 6) return P >= 500 ? id.conifer : id.grass;
  if (P < 700) return id.grass;
  return relief >= 1 && h > 800 && P <= 1500 ? id.conifer : id.decid;
}

/** Majority filter: a cell surrounded mostly by one other biome joins it, so zones read as regions,
 * not cell speckle. Coasts, wetlands and other site-specific biomes keep their cells. */
const fixed = new Set([id.beach, id.rocky, id.mangrove, id.wetland, id.bog, id.salt, id.glacier, id.alpine]);
function smooth(w: World) {
  const g = w.grid, next = Uint8Array.from(w.biome), count = new Uint8Array(256);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < g.n; i++) {
      const b = w.biome[i]!;
      if (b === 255 || fixed.has(b)) continue;
      let best = b, top = 0, total = 0;
      for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
        const c = w.biome[g.adj[k]!]!;
        if (c === 255 || fixed.has(c)) continue;
        total++;
        if (++count[c]! > top) (top = count[c]!), (best = c);
      }
      for (let k = g.start[i]!; k < g.start[i + 1]!; k++) count[w.biome[g.adj[k]!]!] = 0;
      if (best !== b && top * 2 > total && top >= 3) next[i] = best;
    }
    w.biome.set(next);
  }
}
