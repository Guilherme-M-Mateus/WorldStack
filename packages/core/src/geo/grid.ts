import { Delaunay } from 'd3-delaunay';
import { H, W, rng, type Grid } from './types.js';

/** Jittered square lattice → Voronoi cells (FMG's grid). Arithmetic only, so every engine builds identical cells. */
export function buildGrid(seed: number, cells: number): Grid {
  const spacing = Math.sqrt((W * H) / cells),
    cols = Math.floor(W / spacing),
    rows = Math.floor(H / spacing),
    n = cols * rows,
    random = rng(seed ^ 0x5eed),
    jitter = spacing * 0.45,
    points = new Float64Array(n * 2);
  for (let r = 0, i = 0; r < rows; r++)
    for (let c = 0; c < cols; c++, i++) {
      points[i * 2] = ((c + 0.5) * W) / cols + (random() * 2 - 1) * jitter;
      points[i * 2 + 1] = ((r + 0.5) * H) / rows + (random() * 2 - 1) * jitter;
    }
  const voronoi = new Delaunay(points).voronoi([0, 0, W, H]);
  const x = new Float64Array(n),
    y = new Float64Array(n),
    start = new Int32Array(n + 1),
    vstart = new Int32Array(n + 1),
    border = new Uint8Array(n),
    area = new Float64Array(n),
    adj: number[] = [],
    vx: number[] = [],
    vy: number[] = [];
  for (let i = 0; i < n; i++) {
    x[i] = points[i * 2]!;
    y[i] = points[i * 2 + 1]!;
    for (const j of voronoi.neighbors(i)) adj.push(j);
    start[i + 1] = adj.length;
    const ring = voronoi.cellPolygon(i).slice(0, -1);
    let a = 0;
    for (let k = 0; k < ring.length; k++) {
      const [x0, y0] = ring[k]!,
        [x1, y1] = ring[(k + 1) % ring.length]!;
      a += x0 * y1 - x1 * y0;
      if (x0 <= 0 || y0 <= 0 || x0 >= W || y0 >= H) border[i] = 1;
    }
    if (a < 0) ring.reverse();
    area[i] = Math.abs(a) / 2;
    for (const [px, py] of ring) {
      vx.push(px);
      vy.push(py);
    }
    vstart[i + 1] = vx.length;
  }
  return {
    n, x, y, start, adj: Int32Array.from(adj), border, area,
    vstart, vx: Float64Array.from(vx), vy: Float64Array.from(vy), spacing,
  };
}

/** Cells whose centre lies within r of (px, py), found by flooding out from the cell under the point. */
export function cellsNear(g: Grid, px: number, py: number, r: number, guess = 0) {
  const first = findCell(g, px, py, guess), seen = new Set([first]), queue = [first], out: number[] = [];
  while (queue.length) {
    const i = queue.pop()!;
    if (i !== first && (g.x[i]! - px) ** 2 + (g.y[i]! - py) ** 2 > r * r) continue;
    out.push(i);
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++)
      if (!seen.has(g.adj[k]!)) { seen.add(g.adj[k]!); queue.push(g.adj[k]!); }
  }
  return out;
}

/** Index of the cell containing (px, py): walk from a guess to the nearest centre. */
export function findCell(g: Grid, px: number, py: number, guess = 0) {
  let i = guess, best = (g.x[i]! - px) ** 2 + (g.y[i]! - py) ** 2;
  for (let moved = true; moved; ) {
    moved = false;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!, d = (g.x[j]! - px) ** 2 + (g.y[j]! - py) ** 2;
      if (d < best) { best = d; i = j; moved = true; }
    }
  }
  return i;
}

/** Cells whose centre lies inside the polygon (world units, any winding). */
export function cellsInPolygon(g: Grid, pts: [number, number][]) {
  const out: number[] = [];
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of pts) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y));
  for (let i = 0; i < g.n; i++) {
    const px = g.x[i]!, py = g.y[i]!;
    if (px < x0 || px > x1 || py < y0 || py > y1) continue;
    let hit = false;
    for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
      const [xa, ya] = pts[a]!, [xb, yb] = pts[b]!;
      if (ya > py !== yb > py && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) hit = !hit;
    }
    if (hit) out.push(i);
  }
  return out;
}

/** Neighbour-to-neighbour cells from a to b (greedy walk toward b), both included. */
export function linePath(g: Grid, a: number, b: number) {
  const path = [a];
  for (let cur = a; cur !== b && path.length < g.n; ) {
    let best = cur, bd = (g.x[cur]! - g.x[b]!) ** 2 + (g.y[cur]! - g.y[b]!) ** 2;
    for (let k = g.start[cur]!; k < g.start[cur + 1]!; k++) {
      const j = g.adj[k]!, d = (g.x[j]! - g.x[b]!) ** 2 + (g.y[j]! - g.y[b]!) ** 2;
      if (d < bd) (bd = d), (best = j);
    }
    if (best === cur) break;
    path.push((cur = best));
  }
  return path;
}

/** Connected cells from `start` for which `same` holds. */
export function flood(g: Grid, start: number, same: (i: number) => boolean) {
  const seen = new Uint8Array(g.n), out = [start];
  seen[start] = 1;
  for (let k = 0; k < out.length; k++)
    for (let e = g.start[out[k]!]!; e < g.start[out[k]! + 1]!; e++) {
      const j = g.adj[e]!;
      if (!seen[j] && same(j)) (seen[j] = 1), out.push(j);
    }
  return out;
}
