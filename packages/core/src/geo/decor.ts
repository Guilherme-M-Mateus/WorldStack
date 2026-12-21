import { biomeIds } from './biomes.js';
import { H, W, rng, type Icon, type World } from './types.js';

const DRY = new Set([biomeIds.hot, biomeIds.cold, biomeIds.dunes, biomeIds.steppe]);

function iconSize(id: string, sp: number, r: number) {
  if (id === 'd-giantTree') return sp;
  if (/tree|pine|palm|poplars/.test(id)) return sp * (0.7 + 0.25 * r);
  if (id === 'd-dunes') return sp * (0.7 + 0.3 * r);
  if (id === 'd-glacier') return sp * (1 + 0.3 * r);
  return sp * (0.45 + 0.2 * r);
}

function pickWeighted(pool: [string, number][], r: number) {
  let t = 0;
  for (const [, wt] of pool) t += wt;
  r *= t;
  for (const [id, wt] of pool) if ((r -= wt) < 0) return id;
  return pool[pool.length - 1]![0];
}

export function decorate(w: World, seed: number): void {
  const g = w.grid, sp = g.spacing, rand = rng(seed ^ 0xdec0), cs = sp * 1.5;
  const cols = Math.ceil(W / cs) + 1, rows = Math.ceil(H / cs) + 1;
  const head = new Int32Array(cols * rows).fill(-1), next: number[] = [], icons: Icon[] = [];
  const bucket = (x: number, y: number) => Math.floor(x / cs) + Math.floor(y / cs) * cols;
  const marked = new Set(w.landmarks.map((m) => m.cell));

  const inside = (i: number, px: number, py: number) => {
    let c = false;
    for (let a = g.vstart[i]!, e = g.vstart[i + 1]! - 1, b = e; a <= e; b = a++) {
      const xa = g.vx[a]!, ya = g.vy[a]!, xb = g.vx[b]!, yb = g.vy[b]!;
      if (ya > py !== yb > py && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) c = !c;
    }
    return c;
  };
  const free = (px: number, py: number, size: number) => {
    const bx = Math.floor(px / cs), by = Math.floor(py / cs);
    for (let y = by - 1; y <= by + 1; y++)
      for (let x = bx - 1; x <= bx + 1; x++) {
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
        for (let k = head[x + y * cols]!; k >= 0; k = next[k]!)
          if (Math.hypot(icons[k]!.x - px, icons[k]!.y - py) < 0.3 * (size + icons[k]!.size)) return false;
      }
    return true;
  };
  const place = (i: number, id: string, size: number, centre = false) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let a = g.vstart[i]!; a < g.vstart[i + 1]!; a++) {
      x0 = Math.min(x0, g.vx[a]!); x1 = Math.max(x1, g.vx[a]!);
      y0 = Math.min(y0, g.vy[a]!); y1 = Math.max(y1, g.vy[a]!);
    }
    for (let t = 0; t < 8; t++) {
      const px = centre ? g.x[i]! : x0 + (x1 - x0) * rand(), py = centre ? g.y[i]! : y0 + (y1 - y0) * rand();
      if (!inside(i, px, py) || !free(px, py, size)) continue;
      const b = bucket(px, py);
      next.push(head[b]!);
      head[b] = icons.length;
      icons.push({ x: px, y: py, size, id });
      return;
    }
  };

  for (let i = 0; i < g.n; i++) {
    const b = w.biome[i]!;
    if (b === 255 || w.river[i]! >= 0 || marked.has(i)) continue;
    const relief = w.relief[i]!, r = rand();
    if (relief === 2) {
      const size = sp * (1.5 + 1.1 * Math.min(1, Math.max(0, (w.h[i]! - 1000) / 4000))) * (0.9 + 0.2 * r);
      const cold = w.temp[i]! + w.amp[i]! < 0 || w.h[i]! > 3500;
      if (w.plates.volcanic[i] === 2) place(i, 'k-volcano', Math.max(size, sp * 1.8), true);
      for (let c = Math.max(1, Math.round((g.area[i]! * 0.9) / (size * size))); c > 0; c--) {
        const rocks = DRY.has(b) ? ['k-rocks', 'k-rocksA', 'k-mesa'] : ['k-rocks', 'k-rocksA'];
        place(i, cold ? 'k-peaks' : rocks[Math.floor(rand() * rocks.length)]!, size);
      }
    } else if (relief === 1) {
      const size = sp * 1.15 * (0.9 + 0.2 * r);
      for (let c = Math.max(1, Math.round((g.area[i]! * 0.8) / (size * size))); c > 0; c--)
        place(i, rand() < 0.5 ? 'd-hill' : 'd-hills', size);
    } else {
      const def = w.table[b];
      if (!def) continue;
      if (!def.icons.length) continue;
      const e = (def.density * g.area[i]!) / (sp * sp);
      for (let c = Math.floor(e) + (rand() < e - Math.floor(e) ? 1 : 0); c > 0; c--) {
        const id = pickWeighted(def.icons, rand());
        place(i, id, iconSize(id, sp, rand()));
      }
    }
  }
  icons.sort((a, b) => a.y + a.size - (b.y + b.size));
  w.icons = icons;
}
