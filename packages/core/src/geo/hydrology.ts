// Erosion, drainage, lakes and rivers for terrain v2 (nature.md §3, FMG-style river merging).
import { oceanMask } from './climate.js';
import { rng, type Grid, type Lake, type River } from './types.js';

const EPS = 1e-3; // m added per step so flats drain strictly downhill
const SECONDS = 31.536e6;
const RIVER_SHARE = 0.035; // target share of land cells that are river cells
const RIVER_MULT = 8; // …but never below this many cells' worth of mean runoff, so dry maps get few rivers
const RIVER_FLOOR = 3; // m³/s
const pet = (t: number) => Math.min(2200, Math.max(100, 600 + 40 * t));

/** Priority-flood fill (Barnes 2014, epsilon variant). Seeds: ocean and map-edge cells. `order` is pop order: non-decreasing filled height, so downstream cells come first. */
export function fill(g: Grid, h: Float32Array, water: Uint8Array) {
  const n = g.n, w = new Float64Array(n), order = new Int32Array(n), heap = new Int32Array(n), closed = new Uint8Array(n);
  let size = 0, cnt = 0;
  const push = (i: number) => {
    let k = size++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (w[heap[p]!]! <= w[i]!) break;
      heap[k] = heap[p]!;
      k = p;
    }
    heap[k] = i;
  };
  const pop = () => {
    const top = heap[0]!, last = heap[--size]!;
    let k = 0;
    for (;;) {
      let c = 2 * k + 1;
      if (c >= size) break;
      if (c + 1 < size && w[heap[c + 1]!]! < w[heap[c]!]!) c++;
      if (w[heap[c]!]! >= w[last]!) break;
      heap[k] = heap[c]!;
      k = c;
    }
    heap[k] = last;
    return top;
  };
  for (let i = 0; i < n; i++) if (water[i] === 1 || g.border[i]) { w[i] = h[i]!; closed[i] = 1; push(i); }
  while (size) {
    const c = pop();
    order[cnt++] = c;
    for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
      const j = g.adj[k]!;
      if (closed[j]) continue;
      closed[j] = 1;
      w[j] = Math.max(h[j]!, w[c]! + EPS);
      push(j);
    }
  }
  return { w, order: order.subarray(0, cnt) };
}

/** Generation-time erosion: a few passes of stream-power incision (K·A^0.45·S) along steepest descent plus light hillslope diffusion; in place; never flips land/sea sign; keeps peaks plausible. */
export function erode(g: Grid, h: Float32Array, passes = 3) {
  const n = g.n, K = 0.03, kappa = 0.04, rec = new Int32Array(n), area = new Float32Array(n), next = new Float32Array(n);
  for (let p = 0; p < passes; p++) {
    const sea = oceanMask(g, h).water, { w, order } = fill(g, h, sea);
    rec.fill(-1);
    area.fill(1);
    for (let i = 0; i < n; i++) {
      let b = -1, bw = w[i]!;
      for (let k = g.start[i]!; k < g.start[i + 1]!; k++) if (w[g.adj[k]!]! < bw) { bw = w[g.adj[k]!]!; b = g.adj[k]!; }
      rec[i] = b;
    }
    for (let k = order.length - 1; k >= 0; k--) { const c = order[k]!; if (rec[c]! >= 0) area[rec[c]!]! += area[c]!; }
    // downstream first, so each receiver already holds its new height (implicit scheme: stable for any K)
    for (const c of order) {
      const r = rec[c]!;
      if (sea[c] || r < 0 || h[c]! <= 0) continue;
      const hr = Math.max(h[r]!, 0);
      if (h[c]! <= hr) continue;
      const d = Math.hypot(g.x[c]! - g.x[r]!, g.y[c]! - g.y[r]!) / g.spacing, f = (K * area[c]! ** 0.45) / d;
      h[c] = Math.max(1, (h[c]! + f * hr) / (1 + f));
    }
    next.set(h);
    for (let i = 0; i < n; i++) {
      if (h[i]! <= 0) continue;
      let s = 0;
      for (let k = g.start[i]!; k < g.start[i + 1]!; k++) s += Math.max(h[g.adj[k]!]!, 0);
      next[i] = Math.max(1, h[i]! + kappa * (s / (g.start[i + 1]! - g.start[i]!) - h[i]!));
    }
    h.set(next);
  }
}

/** abundance scales how many rivers form (0 none, 1 normal); block marks cells no river may cross. */
export function hydrology(g: Grid, h: Float32Array, water: Uint8Array, temp: Float32Array, prec: Float32Array, km: number, abundance = 1, block?: Uint8Array) {
  const n = g.n, { w, order } = fill(g, h, water), wat = Uint8Array.from(water);
  const down = new Int32Array(n).fill(-1), to = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (water[i] === 1) continue;
    let b = -1, bw = w[i]!;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) if (w[g.adj[k]!]! < bw) { bw = w[g.adj[k]!]!; b = g.adj[k]!; }
    down[i] = b;
    to[i] = b >= 0 && water[b] !== 1 ? b : -1;
  }
  // Turc runoff in m³/s per cell
  const q0 = new Float64Array(n), unit = (km * km * 1e6) / 1000 / SECONDS;
  let landCells = 0, runoffSum = 0;
  for (let i = 0; i < n; i++) {
    if (water[i] === 1) continue;
    const t = temp[i]!, p = prec[i]!, L = Math.max(100, 300 + 25 * t + 0.05 * t ** 3);
    q0[i] = Math.max(0, p - p / Math.sqrt(0.9 + (p / L) ** 2)) * g.area[i]! * unit;
    runoffSum += q0[i]!;
    landCells++;
  }

  // Depressions: connected cells the fill raised by > 0.5 m. Smaller than 2 cells or 5 m deep: just filled.
  const bid = new Int32Array(n).fill(-1), outletOf = new Int32Array(n).fill(-1);
  const basins: { cells: number[]; outlet: number; exits: number[] }[] = [];
  for (let s = 0; s < n; s++) {
    if (water[s] === 1 || bid[s]! !== -1 || w[s]! - h[s]! <= 0.5) continue;
    const id = basins.length, cells = [s];
    let depth = 0;
    bid[s] = id;
    for (let qi = 0; qi < cells.length; qi++) {
      const c = cells[qi]!;
      depth = Math.max(depth, w[c]! - h[c]!);
      for (let k = g.start[c]!; k < g.start[c + 1]!; k++) {
        const j = g.adj[k]!;
        if (bid[j] === -1 && water[j] !== 1 && w[j]! - h[j]! > 0.5) { bid[j] = id; cells.push(j); }
      }
    }
    const exits = cells.filter((c) => down[c]! >= 0 && bid[down[c]!] !== id);
    if (cells.length < 2 || depth < 5 || !exits.length) { for (const c of cells) bid[c] = -2; continue; }
    const outlet = exits.reduce((a, b) => (w[b]! < w[a]! ? b : a));
    outletOf[outlet] = id;
    basins.push({ cells, outlet, exits });
  }

  // Accumulate discharge downstream; settle each lake's water balance when its outlet is reached (all inflow is in by then).
  const q = Float64Array.from(q0), lakes: Lake[] = [], lake = new Int32Array(n).fill(-1), endo = new Int32Array(n).fill(-1);
  for (let k = order.length - 1; k >= 0; k--) {
    const c = order[k]!;
    if (water[c] === 1) continue;
    const bi = outletOf[c]!;
    if (bi >= 0) {
      const { cells, exits } = basins[bi]!;
      let own = 0, areaM2 = 0, pm = 0, tm = 0;
      for (const m of cells) { own += q0[m]!; areaM2 += g.area[m]! * km * km * 1e6; pm += prec[m]!; tm += temp[m]!; }
      pm /= cells.length;
      tm /= cells.length;
      const ext = Math.max(0, q[c]! - own), evap = 0.7 * pet(tm), net = ext + ((pm - evap) / 1000) * areaM2 / SECONDS;
      if (net >= 0) {
        q[c] = net;
        lakes.push({ cells, level: w[c]!, outlet: c, salty: false, dry: false });
        for (const m of cells) { wat[m] = 2; lake[m] = lakes.length - 1; }
      } else {
        // endorheic: the lake shrinks to the area where evaporation equals inflow (lowest cells first)
        const want = ext / (((evap - pm) / 1000) / SECONDS), low = cells.slice().sort((a, b) => h[a]! - h[b]!), wet: number[] = [];
        for (let a = 0, sum = 0; a < low.length && (!wet.length || sum < want); a++) {
          wet.push(low[a]!);
          sum += g.area[low[a]!]! * km * km * 1e6;
        }
        const dry = pm < 0.3 * pet(tm);
        lakes.push({ cells: wet, level: h[wet[wet.length - 1]!]!, outlet: -1, salty: true, dry });
        for (const m of wet) { lake[m] = lakes.length - 1; if (!dry) wat[m] = 2; }
        for (const m of cells) endo[m] = lakes.length - 1;
        for (const e of exits) to[e] = -1;
      }
    }
    if (to[c]! >= 0) q[to[c]!]! += q[c]!;
  }

  // Rivers are cells with q ≥ qMin
  const landQ = Float64Array.from(q.filter((_, i) => water[i] !== 1)).sort();
  const share = Math.min(0.5, RIVER_SHARE * abundance);
  const qMin = abundance <= 0 ? Infinity
    : Math.max(RIVER_FLOOR / abundance, (RIVER_MULT * runoffSum) / abundance / Math.max(1, landCells), landQ[Math.floor(landQ.length * (1 - share))] ?? 0);
  for (let i = 0; i < n; i++) {
    // W12: rare small lakes on glaciated shields (sea-level temperature below ~6.5 °C ≈ latitude > 50°)
    if (wat[i] !== 0 || lake[i]! >= 0 || endo[i]! >= 0 || g.border[i] || q[i]! >= qMin || h[i]! >= 600) continue;
    const cold = 6.5 - (temp[i]! + (6.5 * Math.max(h[i]!, 0)) / 1000);
    if (cold <= 0) continue;
    let slope = 0, shore = false;
    for (let k = g.start[i]!; k < g.start[i + 1]!; k++) {
      const j = g.adj[k]!;
      if (wat[j] !== 0) shore = true;
      slope = Math.max(slope, Math.abs(h[i]! - h[j]!) / (Math.hypot(g.x[i]! - g.x[j]!, g.y[i]! - g.y[j]!) * km * 1000));
    }
    if (shore || slope > 0.01 || rng(i + 0x1a4e)() >= 0.003 + 0.007 * Math.min(1, cold / 15)) continue;
    wat[i] = 2;
    lake[i] = lakes.length;
    lakes.push({ cells: [i], level: h[i]!, outlet: to[i]!, salty: false, dry: false });
  }

  const isR = (c: number) => wat[c] === 0 && lake[c]! < 0 && endo[c]! < 0 && q[c]! >= qMin && !block?.[c];
  const rid = new Int32Array(n).fill(-1), ord = new Uint8Array(n), last: number[] = [];
  const raw: { cells: number[]; order: number; mouth: number; joined: boolean }[] = [];
  for (let k = order.length - 1; k >= 0; k--) {
    const c = order[k]!;
    if (!isR(c)) continue;
    const ups: number[] = [];
    let best = -1;
    for (let a = g.start[c]!; a < g.start[c + 1]!; a++) {
      const j = g.adj[a]!;
      if (to[j] === c && isR(j)) { ups.push(j); if (best < 0 || q[j]! > q[best]!) best = j; }
    }
    let top = 0, tied = 0;
    for (const j of ups) { if (ord[j]! > top) { top = ord[j]!; tied = 1; } else if (ord[j] === top) tied++; }
    ord[c] = ups.length ? (tied >= 2 ? top + 1 : top) : 1;
    const id = best < 0 ? raw.push({ cells: [], order: 1, mouth: -1, joined: false }) - 1 : rid[best]!;
    rid[c] = id;
    raw[id]!.cells.push(c);
    raw[id]!.order = ord[c]!;
    last[id] = c;
    for (const j of ups) if (j !== best) { // the smaller flow ends at the confluence
      const t = raw[rid[j]!]!;
      t.cells.push(c);
      t.mouth = c;
      raw[id]!.joined = true;
    }
  }
  raw.forEach((r, id) => {
    if (r.mouth >= 0) return;
    const d = down[last[id]!]!;
    r.mouth = d < 0 ? -1 : endo[d]! >= 0 ? lakes[endo[d]!]!.cells[0]! : d;
  });
  const remap = new Int32Array(raw.length).fill(-1), rivers: River[] = [];
  raw.forEach((r, id) => {
    const sea = r.mouth === -1 || wat[r.mouth] === 1;
    if (r.cells.length < 3 && !sea && !r.joined) return;
    remap[id] = rivers.length;
    rivers.push({ cells: r.cells, order: r.order, mouth: r.mouth });
  });
  const river = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (rid[i]! >= 0) river[i] = remap[rid[i]!]!;

  return { water: wat, to, q: Float32Array.from(q), rivers, river, lakes, lake, qMin };
}
