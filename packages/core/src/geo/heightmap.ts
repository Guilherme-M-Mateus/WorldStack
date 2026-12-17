// Land shape + tectonic plates for terrain v2.
//
// The template interpreter and the template scripts below are ported from
// Azgaar's Fantasy-Map-Generator (https://github.com/Azgaar/Fantasy-Map-Generator,
// MIT License, © 2017-2024 Max Haniyeu): heightmap-templates.ts and the
// Hill/Pit/Range/Trough/Strait/Mask/Invert/Add/Multiply/Smooth operations.
// Plates, uplift and ocean depth are our own (docs/superpowers/specs/2026-12-17-terrain-v2-design.md).
import { findCell } from './grid.js';
import { H, W, rng, type Grid, type Plates } from './types.js';

export const templates = [
  'Continents', 'Archipelago', 'Pangea', 'Mediterranean', 'Peninsula', 'Isthmus', 'Volcanic island',
  'High island', 'Low island', 'Atoll', 'Shattered', 'Old world', 'Fractious', 'Taklamakan',
] as const;
export type Template = (typeof templates)[number];

/** FMG scripts, one "Tool a b c d" step per line (numbers may be "lo-hi" ranges). */
const scripts: Record<Template, string> = {
  'Volcanic island': `Hill 1 90-100 44-56 40-60
Multiply 0.8 50-100
Range 1.5 30-55 45-55 40-60
Smooth 3
Hill 1.5 35-45 25-30 20-75
Hill 1 35-55 75-80 25-75
Hill 0.5 20-25 10-15 20-25
Mask 3`,
  'High island': `Hill 1 90-100 65-75 47-53
Add 7 all
Hill 5-6 20-30 25-55 45-55
Range 1 40-50 45-55 45-55
Multiply 0.8 land
Mask 3
Smooth 2
Trough 2-3 20-30 20-30 20-30
Trough 2-3 20-30 60-80 70-80
Hill 1 10-15 60-60 50-50
Hill 1.5 13-16 15-20 20-75
Range 1.5 30-40 15-85 30-40
Range 1.5 30-40 15-85 60-70
Pit 3-5 10-30 15-85 20-80`,
  'Low island': `Hill 1 90-99 60-80 45-55
Hill 1-2 20-30 10-30 10-90
Smooth 2
Hill 6-7 25-35 20-70 30-70
Range 1 40-50 45-55 45-55
Trough 2-3 20-30 15-85 20-30
Trough 2-3 20-30 15-85 70-80
Hill 1.5 10-15 5-15 20-80
Hill 1 10-15 85-95 70-80
Pit 5-7 15-25 15-85 20-80
Multiply 0.4 20-100
Mask 4`,
  Continents: `Hill 1 80-85 60-80 40-60
Hill 1 80-85 20-30 40-60
Hill 6-7 15-30 25-75 15-85
Multiply 0.6 land
Hill 8-10 5-10 15-85 20-80
Range 1-2 30-60 5-15 25-75
Range 1-2 30-60 80-95 25-75
Range 0-3 30-60 80-90 20-80
Strait 2 vertical
Strait 1 vertical
Smooth 3
Trough 3-4 15-20 15-85 20-80
Trough 3-4 5-10 45-55 45-55
Pit 3-4 10-20 15-85 20-80
Mask 4`,
  Archipelago: `Add 11 all
Range 2-3 40-60 20-80 20-80
Hill 5 15-20 10-90 30-70
Hill 2 10-15 10-30 20-80
Hill 2 10-15 60-90 20-80
Smooth 3
Trough 10 20-30 5-95 5-95
Strait 2 vertical
Strait 2 horizontal`,
  Atoll: `Hill 1 75-80 50-60 45-55
Hill 1.5 30-50 25-75 30-70
Hill .5 30-50 25-35 30-70
Smooth 1
Multiply 0.2 25-100
Hill 0.5 10-20 50-55 48-52`,
  Mediterranean: `Range 4-6 30-80 0-100 0-10
Range 4-6 30-80 0-100 90-100
Hill 6-8 30-50 10-90 0-5
Hill 6-8 30-50 10-90 95-100
Multiply 0.9 land
Mask -2
Smooth 1
Hill 2-3 30-70 0-5 20-80
Hill 2-3 30-70 95-100 20-80
Trough 3-6 40-50 0-100 0-10
Trough 3-6 40-50 0-100 90-100`,
  Peninsula: `Range 2-3 20-35 40-50 0-15
Add 5 all
Hill 1 90-100 10-90 0-5
Add 13 all
Hill 3-4 3-5 5-95 80-100
Hill 1-2 3-5 5-95 40-60
Trough 5-6 10-25 5-95 5-95
Smooth 3
Invert 0.4 both`,
  Pangea: `Hill 1-2 25-40 15-50 0-10
Hill 1-2 5-40 50-85 0-10
Hill 1-2 25-40 50-85 90-100
Hill 1-2 5-40 15-50 90-100
Hill 8-12 20-40 20-80 48-52
Smooth 2
Multiply 0.7 land
Trough 3-4 25-35 5-95 10-20
Trough 3-4 25-35 5-95 80-90
Range 5-6 30-40 10-90 35-65`,
  Isthmus: `Hill 5-10 15-30 0-30 0-20
Hill 5-10 15-30 10-50 20-40
Hill 5-10 15-30 30-70 40-60
Hill 5-10 15-30 50-90 60-80
Hill 5-10 15-30 70-100 80-100
Smooth 2
Trough 4-8 15-30 0-30 0-20
Trough 4-8 15-30 10-50 20-40
Trough 4-8 15-30 30-70 40-60
Trough 4-8 15-30 50-90 60-80
Trough 4-8 15-30 70-100 80-100
Invert 0.25 x`,
  Shattered: `Hill 8 35-40 15-85 30-70
Trough 10-20 40-50 5-95 5-95
Range 5-7 30-40 10-90 20-80
Pit 12-20 30-40 15-85 20-80`,
  Taklamakan: `Hill 1-3 20-30 30-70 30-70
Hill 2-4 60-85 0-5 0-100
Hill 2-4 60-85 95-100 0-100
Hill 3-4 60-85 20-80 0-5
Hill 3-4 60-85 20-80 95-100
Smooth 3`,
  'Old world': `Range 3 70 15-85 20-80
Hill 2-3 50-70 15-45 20-80
Hill 2-3 50-70 65-85 20-80
Hill 4-6 20-25 15-85 20-80
Multiply 0.5 land
Smooth 2
Range 3-4 20-50 15-35 20-45
Range 2-4 20-50 65-85 45-80
Strait 3-7 vertical
Trough 6-8 20-50 15-85 45-65
Pit 5-6 20-30 10-90 10-90`,
  Fractious: `Hill 12-15 50-80 5-95 5-95
Mask -1.5
Mask 3
Add -20 30-100
Range 6-8 40-50 5-95 10-90`,
};

const SEA = 20; // FMG sea level
const LAND_SCALE = 3400; // metres at FMG height 100
const MAX_H = 8800;
const CONV = 0.3; // |convergence| below this is a transform boundary

const num = (s: string, r: () => number) => {
  const m = /^(-?\d*\.?\d+)(?:-(\d*\.?\d+))?$/.exec(s);
  if (!m) throw Error('Bad template number ' + s);
  const a = +m[1]!, b = m[2] === undefined ? a : +m[2];
  return a + (b - a) * r();
};
const count = (s: string, r: () => number) => {
  const v = num(s, r);
  return Math.floor(v) + (r() < v % 1 ? 1 : 0);
};
const lim = (v: number) => (v < 0 ? 0 : v > 100 ? 100 : v);
const hash = (i: number, s: number) => {
  let x = Math.imul(i ^ s, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};

/** Runs an FMG script on the grid; result in FMG units 0..100. */
function runScript(g: Grid, r: () => number, text: string): Float32Array {
  const n = g.n, h = new Float32Array(n), change = new Uint8Array(n) /* FMG heights are integers: truncation is what limits blob size */, used = new Uint8Array(n),
    queue = new Int32Array(n), sp = g.spacing;
  const t = (a: number, b: number, c: number) => (n <= 20000 ? a + (b - a) * Math.max(0, n - 10000) / 10000 : b + (c - b) * Math.min(1, (n - 20000) / 20000));
  const blob = t(0.98, 0.99, 0.993), line = t(0.81, 0.82, 0.84);
  let guess = 0;
  const at = (px: number, py: number) => (guess = findCell(g, px, py, guess));
  const place = (rx: string, ry: string) => at((num(rx, r) / 100) * W, (num(ry, r) / 100) * H);

  const walk = (from: number, to: number, randomness: number) => {
    const path = [from];
    used[from] = 1;
    for (let cur = from; cur !== to && path.length < n; ) {
      let best = -1, bd = Infinity;
      for (let k = g.start[cur]!; k < g.start[cur + 1]!; k++) {
        const j = g.adj[k]!;
        if (used[j]) continue;
        let d = (g.x[j]! - g.x[to]!) ** 2 + (g.y[j]! - g.y[to]!) ** 2;
        if (r() < randomness) d /= 2;
        if (d < bd) { bd = d; best = j; }
      }
      if (best < 0) break;
      used[best] = 1;
      path.push(best);
      cur = best;
    }
    return path;
  };
  /** Grows rings outwards from `cells`; step(ring cells, index) returns false to stop. Returns rings processed. */
  const spread = (cells: number[], step: (ring: number[], i: number) => boolean) => {
    const touched = cells.slice();
    for (const c of cells) used[c] = 1;
    let cur = cells, i = 0;
    for (; cur.length && step(cur, i); i++) {
      const next: number[] = [];
      for (const c of cur)
        for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
          const j = g.adj[k]!;
          if (!used[j]) { used[j] = 1; next.push(j); touched.push(j); }
        }
      cur = next;
    }
    for (const c of touched) used[c] = 0;
    return i;
  };

  const hill = (a: string[]) => {
    for (let c = count(a[0]!, r); c > 0; c--) {
      const hh = num(a[1]!, r);
      let s = place(a[2]!, a[3]!);
      for (let i = 0; i < 50 && h[s]! + hh > 90; i++) s = place(a[2]!, a[3]!);
      change.fill(0);
      change[s] = hh;
      let qh = 0, qt = 0;
      queue[qt++] = s;
      while (qh < qt) {
        const q = queue[qh++]!;
        for (let k = g.start[q]!; k < g.start[q + 1]!; k++) {
          const j = g.adj[k]!;
          if (change[j]) continue;
          change[j] = change[q]! ** blob * (r() * 0.2 + 0.9);
          if (change[j]! > 1) queue[qt++] = j;
        }
      }
      for (let i = 0; i < n; i++) h[i] = lim(h[i]! + change[i]!);
    }
  };
  const pit = (a: string[]) => {
    for (let c = count(a[0]!, r); c > 0; c--) {
      const hh = num(a[1]!, r);
      let s = place(a[2]!, a[3]!);
      for (let i = 0; i < 50 && h[s]! < SEA; i++) s = place(a[2]!, a[3]!);
      change.fill(0);
      change[s] = hh;
      h[s] = lim(h[s]! - hh);
      let qh = 0, qt = 0;
      queue[qt++] = s;
      while (qh < qt) {
        const q = queue[qh++]!;
        for (let k = g.start[q]!; k < g.start[q + 1]!; k++) {
          const j = g.adj[k]!;
          if (change[j]) continue;
          change[j] = change[q]! ** blob * (r() * 0.2 + 0.9);
          h[j] = lim(h[j]! - change[j]! * (r() * 0.2 + 0.9));
          if (change[j]! > 1) queue[qt++] = j;
        }
      }
    }
  };
  /** Range (sign +1) or Trough (sign -1): a wandering ridge line spread outwards ring by ring. */
  const range = (a: string[], sign: number) => {
    const trough = sign < 0, minD = W / 8, maxD = trough ? W / 2 : W / 3;
    for (let c = count(a[0]!, r); c > 0; c--) {
      let hh = num(a[1]!, r);
      let s = place(a[2]!, a[3]!);
      if (trough) for (let i = 0; i < 50 && h[s]! < SEA; i++) s = place(a[2]!, a[3]!);
      let ex = 0, ey = 0;
      for (let i = 0; i < 50; i++) {
        ex = r() * W * 0.8 + W * 0.1;
        ey = r() * H * 0.7 + H * 0.15;
        const d = Math.abs(ex - g.x[s]!) + Math.abs(ey - g.y[s]!);
        if (d >= minD && d <= maxD) break;
      }
      const ridge = walk(s, at(ex, ey), trough ? 0.2 : 0.15);
      const nRings = spread(ridge, (ring) => {
        if (hh < 2) return false;
        for (const c of ring) h[c] = lim(h[c]! + sign * hh * (r() * 0.3 + 0.85));
        hh = hh ** line - 1;
        return true;
      });
      if (!trough)
        for (let i = 0; i < ridge.length; i += 6) {
          let cur2 = ridge[i]!;
          for (let step = 0; step < nRings; step++) {
            let m = -1;
            for (let k = g.start[cur2]!; k < g.start[cur2 + 1]!; k++) {
              const j = g.adj[k]!;
              if (m < 0 || h[j]! < h[m]!) m = j;
            }
            if (m < 0) break;
            h[m] = (2 * h[cur2]! + h[m]!) / 3;
            cur2 = m;
          }
        }
    }
  };
  const strait = (a: string[]) => {
    const vertical = a[1] === 'vertical',
      width = Math.min(Math.round(num(a[0]!, r)), Math.floor((vertical ? W : H) / sp / 3));
    if (width < 1) return;
    const p = 0.3 + 0.4 * r(), q = 0.3 + 0.4 * r();
    const from = vertical ? at(p * W, 0) : at(0, p * H), to = vertical ? at(q * W, H) : at(W, q * H);
    const path = walk(from, to, 0.2);
    spread(path, (ring, i) => {
      if (i >= width) return false;
      const e = 0.9 - (0.1 / width) * (width - i);
      for (const c of ring) h[c] = h[c]! ** e;
      return true;
    });
  };
  const spec = (s: string | undefined): [number, number] =>
    s === 'land' ? [SEA, 100] : !s || s === 'all' ? [0, 100] : (s.split('-').map(Number) as [number, number]);

  for (const line0 of text.split('\n')) {
    const [tool, ...a] = line0.trim().split(/\s+/);
    if (tool === 'Hill') hill(a);
    else if (tool === 'Pit') pit(a);
    else if (tool === 'Range') range(a, 1);
    else if (tool === 'Trough') range(a, -1);
    else if (tool === 'Strait') strait(a);
    else if (tool === 'Mask') {
      const power = num(a[0]!, r), fr = Math.abs(power);
      for (let i = 0; i < n; i++) {
        const nx = (2 * g.x[i]!) / W - 1, ny = (2 * g.y[i]!) / H - 1;
        let d = (1 - nx * nx) * (1 - ny * ny);
        if (power < 0) d = 1 - d;
        h[i] = (h[i]! * (fr - 1) + h[i]! * d) / fr;
      }
    } else if (tool === 'Smooth') {
      const fr = num(a[0]!, r), src = h.slice();
      for (let i = 0; i < n; i++) {
        let s = src[i]!, c = 1;
        for (let k = g.start[i]!; k < g.start[i + 1]!; k++, c++) s += src[g.adj[k]!]!;
        const m = s / c;
        h[i] = fr === 1 ? m : (src[i]! * (fr - 1) + m) / fr;
      }
    } else if (tool === 'Add' || tool === 'Multiply') {
      const v = num(a[0]!, r), [lo, hi] = spec(a[1]), land = a[1] === 'land';
      for (let i = 0; i < n; i++) {
        if (h[i]! < lo || h[i]! > hi) continue;
        if (tool === 'Add') h[i] = land ? Math.max(h[i]! + v, SEA) : lim(h[i]! + v);
        else h[i] = lim(land ? (h[i]! - SEA) * v + SEA : h[i]! * v);
      }
    } else if (tool === 'Invert') {
      if (r() >= num(a[0]!, r)) continue;
      const fx = a[1] !== 'y', fy = a[1] !== 'x', src = h.slice();
      for (let i = 0; i < n; i++) h[i] = src[at(fx ? W - g.x[i]! : g.x[i]!, fy ? H - g.y[i]! : g.y[i]!)]!;
    } else throw Error('Unknown template tool ' + tool);
  }
  return h;
}

type Analysis = { plates: Plates; /** Metres added by tectonics; positive on open water means a new island. */ delta: Float32Array; plate: Int32Array };

/** Plate layout, volcanic flags and tectonic uplift. Depends only on (g, seed, h). */
function analyse(g: Grid, seed: number, h: Float32Array): Analysis {
  const n = g.n, sp = g.spacing, r = rng(seed ^ 0x71a7e5), s32 = seed | 0;
  const isLand = (i: number) => h[i]! > 0;

  // Seeds: ~45% on land so continental plates exist; spaced apart.
  const k = 8 + Math.floor(r() * 7), seeds: number[] = [], land: number[] = [], sea: number[] = [];
  for (let i = 0; i < n; i++) (isLand(i) ? land : sea).push(i);
  for (let p = 0; p < k; p++) {
    const pool = p < Math.round(k * 0.45) && land.length ? land : sea.length ? sea : land;
    let c = 0;
    for (let tries = 0; tries < 40; tries++) {
      c = pool[Math.floor(r() * pool.length)]!;
      if (seeds.every((o) => (g.x[o]! - g.x[c]!) ** 2 + (g.y[o]! - g.y[c]!) ** 2 > 150 * 150)) break;
    }
    if (seeds.includes(c)) for (c = 0; seeds.includes(c); c++);
    seeds.push(c);
  }
  // Randomised multi-source flood fill; crossing the coast is rare, so plate edges follow coasts.
  const plate = new Int32Array(n).fill(-1), front: number[] = [];
  seeds.forEach((c, p) => { plate[c] = p; front.push(c); });
  while (front.length) {
    const fi = Math.floor(r() * front.length), f = front[fi]!;
    let pick = -1, open = false, cnt = 0;
    for (let e = g.start[f]!; e < g.start[f + 1]!; e++) {
      const j = g.adj[e]!;
      if (plate[j]! >= 0) continue;
      open = true;
      if (isLand(j) === isLand(f) || r() < 0.12) if (r() * ++cnt < 1) pick = j;
    }
    if (!open) { front[fi] = front[front.length - 1]!; front.pop(); }
    else if (pick >= 0) { plate[pick] = plate[f]!; front.push(pick); }
  }
  const vx = new Float64Array(k), vy = new Float64Array(k), size = new Int32Array(k), dry = new Int32Array(k);
  for (let p = 0; p < k; p++) {
    const a = r() * Math.PI * 2, v = 0.4 + r() * 1.1;
    vx[p] = Math.cos(a) * v;
    vy[p] = Math.sin(a) * v;
  }
  for (let i = 0; i < n; i++) { size[plate[i]!]!++; if (h[i]! > -200) dry[plate[i]!]!++; }
  const cont = Array.from(size, (s, p) => dry[p]! * 2 > s);

  // Convergence at boundary cells (>0 converging) and the strongest neighbouring plate.
  const boundary = new Float32Array(n), other = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = plate[i]!;
    let sum = 0, c = 0, strong = 0;
    for (let e = g.start[i]!; e < g.start[i + 1]!; e++) {
      const j = g.adj[e]!, b = plate[j]!;
      if (b === a) continue;
      const dx = g.x[j]! - g.x[i]!, dy = g.y[j]! - g.y[i]!, l = Math.hypot(dx, dy) || 1;
      const rel = ((vx[a]! - vx[b]!) * dx + (vy[a]! - vy[b]!) * dy) / l;
      sum += rel;
      c++;
      if (Math.abs(rel) >= strong) { strong = Math.abs(rel); other[i] = b; }
    }
    if (c) boundary[i] = sum / c;
  }
  // Distance (cells) to the nearest boundary cell, and which one it is.
  const reach = Math.ceil(110 / sp), dist = new Int16Array(n).fill(-1), src = new Int32Array(n).fill(-1), queue = new Int32Array(n);
  let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) if (other[i]! >= 0) { dist[i] = 0; src[i] = i; queue[qt++] = i; }
  while (qh < qt) {
    const q = queue[qh++]!;
    if (dist[q]! >= reach) continue;
    for (let e = g.start[q]!; e < g.start[q + 1]!; e++) {
      const j = g.adj[e]!;
      if (dist[j]! >= 0) continue;
      dist[j] = dist[q]! + 1;
      src[j] = src[q]!;
      queue[qt++] = j;
    }
  }

  const delta = new Float32Array(n), volcanic = new Uint8Array(n);
  const flag = (c: number, salt: number) => { volcanic[c] = hash(c, s32 ^ salt) < 0.125 ? 2 : 1; };
  const gauss = (x: number, w: number) => Math.exp(-((x / w) ** 2));
  const arcCells = 2, arcW = Math.max(1.5 * sp, 14), trenchW = Math.max(1.5 * sp, 18);
  for (let c = 0; c < n; c++) {
    const s = src[c]!;
    if (s < 0) continue;
    const a = plate[s]!, b = other[s]!, own = plate[c]!;
    if (own !== a && own !== b) continue;
    const oth = own === a ? b : a, cv = boundary[s]!, d = dist[c]! * sp, f = 0.75 + 0.5 * hash(s, s32), st = Math.min(Math.abs(cv), 2.5), ground = isLand(c);
    if (cv > CONV) {
      if (cont[own] && cont[oth]) {
        if (ground) delta[c] = delta[c]! + ((2500 + 1400 * st) * f * gauss(d, 45));
      } else if (cont[own]) {
        if (!ground) continue;
        delta[c] = delta[c]! + ((1500 + 900 * st) * f * gauss(d - arcCells * sp, arcW));
        if (dist[c] === arcCells) flag(c, 1);
      } else if (cont[oth]) {
        if (!ground) delta[c] = delta[c]! - ((1800 + 400 * st) * gauss(d, trenchW));
      } else if (own < oth) {
        const hh = hash(c, s32 ^ 2);
        if (dist[c]! >= 2 && dist[c]! <= 3 && hh < 0.35) {
          delta[c] = delta[c]! + (ground ? 400 : 120 + 800 * hash(c, s32 ^ 3));
          flag(c, 4);
        }
      } else if (!ground) delta[c] = delta[c]! - ((1500 + 300 * st) * gauss(d, trenchW));
    } else if (cv < -CONV && cont[own] && cont[oth] && ground) {
      delta[c] = delta[c]! - ((300 + 500 * hash(s, s32 ^ 5)) * gauss(d, Math.max(sp, 12)));
      if (dist[c]! <= 1 && hash(c, s32 ^ 6) < 0.3) volcanic[c] = 1;
    }
  }

  // Hotspots: a chain along the plate's past path; the active end (head) is the highest.
  for (let hs = Math.floor(r() * 3); hs > 0; hs--) {
    let c = Math.floor(r() * n);
    for (let t = 0; t < 50 && other[c]! >= 0; t++) c = Math.floor(r() * n);
    const p = plate[c]!, len = 3 + Math.floor(r() * 4), seen = new Set<number>();
    for (let step = 0; step < len && !seen.has(c); step++) {
      seen.add(c);
      const amp = 1800 * 0.55 ** step;
      if (isLand(c) || step <= 2) {
        delta[c] = delta[c]! + (amp);
        volcanic[c] = Math.max(volcanic[c]!, step === 0 ? 2 : 1);
      }
      let best = c, bd = -Infinity;
      for (let e = g.start[c]!; e < g.start[c + 1]!; e++) {
        const j = g.adj[e]!, dot = -(vx[p]! * (g.x[j]! - g.x[c]!) + vy[p]! * (g.y[j]! - g.y[c]!));
        if (dot > bd) { bd = dot; best = j; }
      }
      c = best;
    }
  }
  return { plates: { plate, volcanic, boundary }, delta, plate };
}

export function plates(g: Grid, seed: number, h: Float32Array): Plates {
  return analyse(g, seed, h).plates;
}

export function heightmap(g: Grid, seed: number, template: Template, sea: number): { h: Float32Array; plates: Plates } {
  const n = g.n, sp = g.spacing, u = runScript(g, rng(seed ^ 0x4e1d), scripts[template]);
  const L = SEA + (sea - 50) * 0.3, prov = new Float32Array(n);
  for (let i = 0; i < n; i++)
    prov[i] = u[i]! >= L ? 1 + ((u[i]! - L) / (100 - L)) ** 2 * LAND_SCALE : -1 - ((L - u[i]!) / L) * 4000;
  const { plates: pl, delta } = analyse(g, seed, prov);

  const land = new Uint8Array(n), h = new Float32Array(n), q = new Int32Array(n), dc = new Int32Array(n).fill(-1);
  let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) if ((land[i] = prov[i]! > 0 || delta[i]! > 0 ? 1 : 0)) { dc[i] = 0; q[qt++] = i; }
  while (qh < qt) {
    const c = q[qh++]!;
    for (let e = g.start[c]!; e < g.start[c + 1]!; e++) if (dc[g.adj[e]!]! < 0) { dc[g.adj[e]!] = dc[c]! + 1; q[qt++] = g.adj[e]!; }
  }
  for (let i = 0; i < n; i++) {
    if (land[i]) h[i] = Math.min(MAX_H, Math.max(prov[i]! > 0 ? prov[i]! + delta[i]! : delta[i]!, 2));
    else {
      const kc = dc[i]! < 0 ? 999 : dc[i]!, active = delta[i]! < -300, shelfW = active ? 0.6 : 2.2;
      const abyss = 3500 + 1200 * hash(pl.plate[i]!, seed) + 250 * (hash(i, seed ^ 7) - 0.5);
      const x = Math.min(1, ((kc - shelfW) * sp) / 90), t = x * x * (3 - 2 * x);
      const depth = kc <= shelfW ? 20 + 130 * (kc / shelfW) : 150 + (abyss - 150) * (x <= 0 ? 0 : t);
      h[i] = Math.min(-1, -depth + delta[i]!);
    }
  }
  // Hillslope smoothing on land only: averages with land neighbours, so the sign never flips.
  const tmp = new Float32Array(n);
  for (let pass = 0; pass < 2; pass++) {
    tmp.set(h);
    for (let i = 0; i < n; i++) {
      if (!land[i]) continue;
      let s = 0, c = 0;
      for (let e = g.start[i]!; e < g.start[i + 1]!; e++) if (land[g.adj[e]!]) { s += tmp[g.adj[e]!]!; c++; }
      if (c) h[i] = 0.7 * tmp[i]! + (0.3 * s) / c;
    }
  }
  return { h, plates: pl };
}
