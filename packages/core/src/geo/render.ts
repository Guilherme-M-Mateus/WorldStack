import { H, W, rng, type Grid, type LandmarkKind, type River, type World } from './types.js';

export type Layers = {
  ocean: string; land: string; texture: string; relief: string; lakes: string;
  rivers: string; coast: string; icons: string; landmarks: string;
};

const round = (v: number) => Math.round(v * 10) / 10;
const point = (x: number, y: number) => round(x) + ' ' + round(y);

// Each polygon corner indexes the outgoing directed edge. Cached: claims and the brush outline on every move.
const meshes = new WeakMap<Grid, ReturnType<typeof build>>();
function topology(g: Grid) {
  let m = meshes.get(g);
  if (!m) meshes.set(g, (m = build(g)));
  return m;
}
function build(g: Grid) {
  const { vx, vy, vstart } = g, count = vx.length;
  const vertex = new Int32Array(count), end = new Int32Array(count);
  const across = new Int32Array(count).fill(-1), cell = new Int32Array(count);
  const corners = new Map<number, number>(), edges = new Map<number, number>();
  for (let k = 0; k < count; k++) {
    // Resolve hash collisions by exact comparison, including on the frame.
    let key = vx[k]! + W * vy[k]!, id = corners.get(key);
    while (id !== undefined && (vx[id] !== vx[k] || vy[id] !== vy[k])) {
      key += W * H;
      id = corners.get(key);
    }
    if (id === undefined) corners.set(key, k);
    vertex[k] = id ?? k;
  }
  for (let i = 0; i < g.n; i++) {
    const first = vstart[i]!, stop = vstart[i + 1]!;
    for (let k = first; k < stop; k++) {
      const a = vertex[k]!, b = vertex[k + 1 === stop ? first : k + 1]!;
      cell[k] = i;
      end[k] = b;
      const twin = edges.get(b * count + a);
      if (twin === undefined) edges.set(a * count + b, k);
      else {
        across[k] = cell[twin]!;
        across[twin] = i;
        edges.delete(b * count + a);
      }
    }
  }
  return { g, vertex, end, across, cell };
}

type Mesh = ReturnType<typeof build>;

function curve(g: Grid, ids: number[], closed: boolean, smooth: number, pins?: Set<number>) {
  const { vx: x, vy: y } = g;
  let last = ids.length - 1;
  const at = (a: number) => point(x[a]!, y[a]!);
  const mid = (a: number, b: number) => point((x[a]! + x[b]!) / 2, (y[a]! + y[b]!) / 2);
  if (closed) {
    // Drop intermediate collinear frame vertices, keeping all four corners.
    ids = ids.filter((a, i) => {
      const prev = ids[i - 1] ?? ids[last]!, next = ids[i + 1] ?? ids[0]!;
      if ((x[a] === 0 || x[a] === W) && x[prev] === x[a] && x[next] === x[a]) return false;
      if ((y[a] === 0 || y[a] === H) && y[prev] === y[a] && y[next] === y[a]) return false;
      return true;
    });
    last = ids.length - 1;
    if (ids.every(a => (x[a] === 0 || x[a] === W) && (y[a] === 0 || y[a] === H))) smooth = 0;
  }
  const first = ids[0]!;
  let d = 'M' + (closed && smooth ? mid(ids[last]!, first) : at(first));
  for (let j = closed && smooth ? 0 : 1; j <= last; j++) {
    const a = ids[j]!, b = ids[j + 1] ?? first;
    const fixed = pins?.has(a) || !x[a] || !y[a] || x[a] === W || y[a] === H;
    if (!smooth || fixed || (!closed && j === last)) d += 'L' + at(a);
    else d += 'Q' + at(a) + ' ' + mid(a, b);
    if (smooth && fixed && (closed || j < last)) d += 'L' + mid(a, b);
  }
  return closed ? d + 'Z' : d;
}

function* boundaries(m: Mesh, inside: (i: number) => boolean, cells?: number[]) {
  const { g, vertex, end, across } = m;
  const next = new Map<number, number>();
  for (let j = 0; j < (cells?.length ?? g.n); j++) {
    const i = cells ? cells[j]! : j;
    if (!inside(i)) continue;
    for (let k = g.vstart[i]!; k < g.vstart[i + 1]!; k++) {
      const other = across[k]!;
      if (other < 0 || !inside(other)) next.set(vertex[k]!, end[k]!);
    }
  }
  for (const start of next.keys()) {
    const ids: number[] = [];
    let a = start;
    do {
      ids.push(a);
      const b = next.get(a)!;
      next.delete(a);
      a = b;
    } while (next.has(a));
    yield ids;
  }
}

/** Largest exterior boundary in fractional map coordinates. A map polygon has a single ring. */
export function outerBoundary(g: Grid, inside: (i: number) => boolean) {
  let best: number[] = [], largest = 0;
  for (const ids of boundaries(topology(g), inside)) {
    let area = 0, prev = ids.at(-1)!;
    for (const i of ids) {
      area += g.vx[prev]! * g.vy[i]! - g.vx[i]! * g.vy[prev]!;
      prev = i;
    }
    if (area > largest) { largest = area; best = ids; }
  }
  return best.map((i): [number, number] => [g.vx[i]! / W, g.vy[i]! / H]);
}

function rings(m: Mesh, inside: (i: number) => boolean, smooth = 2, pins?: Set<number>, cells?: number[]) {
  let d = '';
  for (const ids of boundaries(m, inside, cells)) d += curve(m.g, ids, true, smooth, pins);
  return d;
}

/** Closed even-odd rings. Zero selects straight edges, positive values use a quadratic B-spline. */
export function outline(g: Grid, inside: (i: number) => boolean, smooth = 2): string {
  return rings(topology(g), inside, smooth);
}

/** Trace each shared claim edge once, stopping at junctions. */
export function borders(g: Grid, owner: (i: number) => number): string {
  const { vertex, end, across, cell } = topology(g);
  const links = new Map<number, number[]>();
  function add(a: number, b: number) {
    const list = links.get(a);
    if (list) list.push(b);
    else links.set(a, [b]);
  }
  for (let k = 0; k < across.length; k++) {
    if (across[k]! <= cell[k]!) continue;
    const a = owner(cell[k]!), b = owner(across[k]!);
    if (a === b || (a < 0 && b < 0)) continue;
    add(vertex[k]!, end[k]!);
    add(end[k]!, vertex[k]!);
  }
  const stops = new Set<number>();
  for (const [a, list] of links) if (list.length !== 2) stops.add(a);
  let d = '';
  function trace(start: number) {
    const ids = [start];
    let a = start;
    do {
      const b = links.get(a)!.pop()!, back = links.get(b)!;
      back.splice(back.indexOf(a), 1);
      a = b;
      if (a === start) break;
      ids.push(a);
    } while (!stops.has(a));
    d += curve(g, ids, a === start, 2, stops);
  }
  for (const a of stops) while (links.get(a)!.length) trace(a);
  for (const [a, list] of links) if (list.length) trace(a);
  return d;
}

function catmull(v: number[], i: number, t: number) {
  const b = v[i]!, c = v[i + 1]!, a = v[i - 1] ?? b, d = v[i + 2] ?? c;
  return b + 0.5 * t * (c - a + t * (2*a - 5*b + 4*c - d + t * (3*(b-c) + d-a)));
}

function riverPath(m: Mesh, w: World, r: River, index: number, ref: number) {
  const { g, across, end } = m, random = rng(index);
  const x: number[] = [], y: number[] = [], widths: number[] = [];
  function push(px: number, py: number, width: number) {
    x.push(px);
    y.push(py);
    widths.push(width);
  }
  const last = r.cells.at(-1);
  if (last === undefined) return '';
  const count = r.cells.length - Number(!!w.water[last]);
  if (!count) return '';
  const bank = r.cells[count - 1]!;
  const water = w.water[last] ? last : w.water[r.mouth] ? r.mouth : w.to[bank]!;
  for (let j = 0; j < count; j++) {
    const i = r.cells[j]!, px = g.x[i]!, py = g.y[i]!;
    const width = Math.min(5, 0.5 + 0.8 * Math.sqrt(Math.max(0, w.q[i]!) / ref));
    if (j) {
      const a = x.length - 1, dx = px - x[a]!, dy = py - y[a]!, len = Math.hypot(dx, dy);
      if (!len) continue;
      const amp = Math.min(len * 0.2, 0.5 + 1 / j + Math.max(0, 0.5 - j / 100))
        * (j === count - 1 && w.water[water] ? 0.25 : 1) * (random() < 0.5 ? -1 : 1);
      const bend = (t: number, offset: number) => push(
        x[a]! + dx * t - dy * offset / len, y[a]! + dy * t + dx * offset / len,
        widths[a]! + (width - widths[a]!) * t,
      );
      if (len > g.spacing && j < 20) {
        bend(1 / 3, amp);
        bend(2 / 3, -amp / 2);
      } else bend(0.5, amp);
    }
    push(px, py, width);
  }
  if (w.water[water]) {
    for (let k = g.vstart[bank]!; k < g.vstart[bank + 1]!; k++) {
      if (across[k] !== water) continue;
      const b = end[k]!;
      push((g.vx[k]! + g.vx[b]!) / 2, (g.vy[k]! + g.vy[b]!) / 2, widths.at(-1)!);
      break;
    }
  }
  if (x.length < 2) return '';
  const xs: number[] = [], ys: number[] = [], ws: number[] = [];
  for (let j = 0; j < x.length - 1; j++) {
    for (let s = 0; s < 3; s++) {
      xs.push(catmull(x, j, s/3));
      ys.push(catmull(y, j, s/3));
      ws.push(widths[j]! + (widths[j+1]! - widths[j]!) * s/3);
    }
  }
  xs.push(x.at(-1)!);
  ys.push(y.at(-1)!);
  ws.push(widths.at(-1)!);
  let d = '';
  for (const side of [1, -1]) {
    for (let j = 0; j < xs.length; j++) {
      const i = side === 1 ? j : xs.length - 1 - j;
      const a = Math.max(0, i-1), b = Math.min(xs.length-1, i+1);
      const dx = xs[b]! - xs[a]!, dy = ys[b]! - ys[a]!;
      const scale = side * ws[i]! / (2 * (Math.hypot(dx, dy) || 1));
      d += (d ? 'L' : 'M') + point(xs[i]! - dy*scale, ys[i]! + dx*scale);
    }
  }
  return d + 'Z';
}

const symbols: Record<LandmarkKind, string> = {
  Volcano: 'k-volcano', 'Crater lake': 'd-craterLake', Waterfall: 'd-waterfall',
  Canyon: 'd-canyon', 'Geyser field': 'd-geyser', 'Hot spring': 'd-hotSpring',
  Sinkhole: 'd-sinkhole', 'Giant tree': 'd-giantTree', 'Natural arch': 'd-arch',
  Fjord: 'k-peaks', 'Salt flat': 'd-saltFlat', Oasis: 'd-oasis', Atoll: 'k-waves',
};

function xml(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function use(id: string, x: number, y: number, size: number) {
  return `<use href="#${xml(id)}" x="${round(x-size/2)}" y="${round(y-size)}" width="${round(size)}" height="${round(size)}"/>`;
}

function path(cls: string, d: string, attrs = '') {
  return d ? `<path class="${cls}" fill-rule="evenodd" d="${d}"${attrs}/>` : '';
}

function shaded(w: World, i: number) {
  if (w.water[i]) return false;
  const { grid: g, h } = w;
  let drop = 0;
  for (let k = g.start[i]!; k < g.start[i+1]!; k++) {
    const j = g.adj[k]!;
    drop += (h[i]! - h[j]!) * (g.x[j]! - g.x[i]! + g.y[j]! - g.y[i]!);
  }
  return drop > 100 * g.spacing;
}

export function render(w: World): Layers {
  const { grid: g, water, biome } = w, m = topology(g);
  // Pin triple junctions so independently smoothed fills meet there.
  const degree = new Uint8Array(g.vx.length);
  for (let k = 0; k < m.across.length; k++) {
    if (biome[m.cell[k]!] !== biome[m.across[k]!]) degree[m.vertex[k]!]!++;
  }
  const pins = new Set<number>();
  for (let k = 0; k < degree.length; k++) if (degree[k]! >= 3) pins.add(k);
  const shore = rings(m, i => water[i] !== 1, 2, pins);
  let ocean = `<rect class="sea" width="${W}" height="${H}"/>`;
  for (const band of [-1, -2, -3, -5, -8]) {
    ocean += path('depth', rings(m, i => water[i] === 1 && w.coast[i]! >= band));
  }
  for (const n of [3, 2, 1]) ocean += path('ripple r' + n, shore, ' fill="none"');
  let land = '', texture = '', relief = '', lakes = '', rivers = '', icons = '', landmarks = '';
  let coast = path('coast', shore, ' fill="none"');
  const present = new Set(biome);
  const textures = new Set<string>();
  for (const [id, def] of w.table.entries()) {
    if (!present.has(id)) continue;
    const d = rings(m, i => biome[i] === id, 2, pins);
    land += path('biome', d, ` fill="${def.color}" stroke="${def.color}" stroke-width="0.6"`);
    textures.add(def.texture);
  }
  for (const key of textures) {
    const d = rings(m, i => w.table[biome[i]!]?.texture === key, 2, pins);
    texture += path('texture tex-' + key, d, ` fill="url(#tex-${key})"`);
  }
  for (const [n, level] of [400, 1000, 2000, 3500].entries()) {
    relief += path('hyp h' + (n+1), rings(m, i => !water[i] && w.h[i]! > level));
  }
  relief += path('shade', rings(m, i => shaded(w, i)));
  const mask = new Uint8Array(g.n);
  for (const lake of w.lakes) {
    for (const i of lake.cells) mask[i] = 1;
    const d = rings(m, i => !!mask[i], 2, pins, lake.cells);
    for (const i of lake.cells) mask[i] = 0;
    lakes += path(lake.dry ? 'saltflat' : lake.salty ? 'lake salt' : 'lake', d);
    if (!lake.dry) coast += path('coast', d, ' fill="none"');
  }
  const flows = w.rivers.map(r => {
    const last = r.cells.at(-1)!;
    return w.q[r.mouth] || w.q[w.water[last] ? r.cells.at(-2)! : last] || 0;
  }).sort((a, b) => a - b);
  const mid = flows.length >> 1;
  const ref = ((flows[mid]! + flows[(flows.length - 1) >> 1]!) / 2) || 1;
  for (const [index, r] of w.rivers.entries()) rivers += path('river', riverPath(m, w, r, index, ref));
  for (const icon of w.icons) icons += use(icon.id, icon.x, icon.y, icon.size);
  for (const { cell, kind, name, text, icon: sprite } of w.landmarks) {
    const icon = use(sprite ?? symbols[kind as LandmarkKind] ?? 'k-stones', g.x[cell]!, g.y[cell]!, g.spacing * 2);
    landmarks += `<g class="landmark" data-cell="${cell}"><title>${xml(name)} — ${xml(text)}</title>${icon}</g>`;
  }
  return { ocean, land, texture, relief, lakes, rivers, coast, icons, landmarks };
}
