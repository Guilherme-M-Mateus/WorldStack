import { biomeIds, localRange, slopeDeg } from './biomes.js';
import type { World } from './types.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const score = (v: number) => clamp(Math.round(v), 1, 10);

/** Multi-source BFS over all cells; returns hops (255 = unreached or beyond max). */
function hops(w: World, seeds: number[], max: number) {
  const g = w.grid, d = new Uint8Array(g.n).fill(255), buf = new Int32Array(g.n);
  let tail = 0;
  for (const s of seeds) { d[s] = 0; buf[tail++] = s; }
  for (let head = 0; head < tail; head++) {
    const i = buf[head]!;
    if (d[i]! >= max) continue;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (d[j] === 255) { d[j] = d[i]! + 1; buf[tail++] = j; }
    }
  }
  return d;
}

/** S0-S4 of nature.md: rainfall, humidity, fertility, fauna on 1-10 (water 0). */
export function stats(w: World): void {
  const g = w.grid, n = g.n, kmCell = g.spacing * w.kmPerUnit, km2 = w.kmPerUnit ** 2;
  const land = (i: number) => w.biome[i] !== 255;
  for (const a of [w.fertility, w.fauna, w.humidity, w.rainfall]) a.fill(0);

  // land components -> island areas, and hop distance from the largest one
  const comp = new Int32Array(n).fill(-1), areas: number[] = [], stack: number[] = [];
  for (let s = 0; s < n; s++) {
    if (!land(s) || comp[s]! >= 0) continue;
    let a = 0;
    comp[s] = areas.length;
    for (stack.push(s); stack.length; ) {
      const i = stack.pop()!;
      a += g.area[i]! * km2;
      for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
        const j = g.adj[k]!;
        if (land(j) && comp[j]! < 0) { comp[j] = comp[s]!; stack.push(j); }
      }
    }
    areas.push(a);
  }
  const main = areas.indexOf(Math.max(...areas, 0));
  const fromMain = hops(w, Array.from({ length: n }, (_, i) => i).filter((i) => comp[i] === main), 254);
  const volc = hops(w, Array.from({ length: n }, (_, i) => i).filter((i) => w.plates.volcanic[i]! > 0), 3);

  const rq: number[] = [];
  for (let i = 0; i < n; i++) if (w.river[i]! >= 0) rq.push(w.q[i]!);
  rq.sort((a, b) => a - b);
  const qBig = rq.length ? rq[Math.floor(rq.length * 0.7)]! : Infinity;

  const seen = new Int32Array(16);
  for (let i = 0; i < n; i++) {
    if (!land(i)) continue;
    const T = w.temp[i]!, P = w.prec[i]!, h = w.h[i]!, lat = Math.abs(w.lat[i]!), b = w.biome[i]!;
    const slope = slopeDeg(w, i), ler = localRange(w, i);
    let bigRiver = false, waterAdj = w.river[i]! >= 0, nSeen = 1, distinct = 1;
    seen[0] = b;
    if (w.river[i]! >= 0 && w.q[i]! >= qBig) bigRiver = true;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (w.river[j]! >= 0) { waterAdj = true; if (w.q[j]! >= qBig) bigRiver = true; }
      if (w.water[j] !== 0 || w.biome[j] === biomeIds.wetland || w.biome[j] === biomeIds.bog) waterAdj = true;
      if (land(j) && nSeen < 16 && !seen.subarray(0, nSeen).includes(w.biome[j]!)) { seen[nSeen++] = w.biome[j]!; distinct++; }
    }
    const floodplain = slope < 0.5 && bigRiver;
    const dCoast = (w.coast[i]! - 0.5) * kmCell;
    const pet = Math.max(100, 300 + 25 * T + 0.05 * T ** 3), ai = P / pet;

    // S1, S2
    w.rainfall[i] = score(1 + 9 * Math.sqrt(P / 4000));
    const fog = lat >= 10 && lat <= 30 && P < 250 && w.coast[i] === 1;
    const rh = clamp(30 + (55 * ai) / (ai + 0.5) + 10 * Math.exp(-dCoast / 100) + (waterAdj ? 5 : 0) + (fog ? 5 : 0), 20, 95);
    w.humidity[i] = score(1 + (9 * (rh - 20)) / 70);

    // S3
    let f = 3;
    if (floodplain) f += 3;
    if (volc[i]! <= 3 && P > 500) f += 2.5;
    if ((b === biomeIds.grass || b === biomeIds.steppe) && lat >= 30 && lat <= 55 && P >= 400 && P <= 900) f += 2;
    if (P >= 600 && P <= 1500 && T >= 8 && T <= 22) f += 1;
    if (T > 22 && P > 2000) f -= 1; // leached tropical soils: -1, not -2, so rainforest lands on its 3-4 anchor
    if (T < 3 && P > 400) f -= 2;
    if (T < 0) f -= 2;
    if (P < 250 && !floodplain) f -= 2;
    if (b === biomeIds.salt) f -= 1.5;
    if (slope > 5) f -= 0.15 * (slope - 5);
    if (h > 3000) f -= 1;
    w.fertility[i] = score(f);

    // S0, S4
    const npp = Math.min(3000 / (1 + Math.exp(1.315 - 0.119 * T)), 3000 * (1 - Math.exp(-0.000664 * P)));
    const nppN = clamp(npp / 2500, 0, 1);
    const het = 0.5 * clamp((distinct - 1) / 3, 0, 1) + 0.3 * clamp(ler / 1500, 0, 1) + 0.2 * (waterAdj || w.coast[i] === 1 ? 1 : 0);
    let fauna = 1 + 9 * clamp(nppN ** 0.8 * (0.6 + 0.4 * Math.cos((lat * Math.PI) / 180)) * (1 + 0.3 * het), 0, 1);
    const area = areas[comp[i]!]!;
    const dMain = comp[i] === main ? 0 : fromMain[i]! === 255 ? 2000 : fromMain[i]! * kmCell;
    fauna *= Math.min(1, (area / 1e6) ** 0.2) * (1 - 0.3 * Math.min(1, dMain / 2000));
    fauna *= 1 - 0.12 * Math.max(0, h / 1000 - 1.5);
    w.fauna[i] = score(fauna);
  }
}
