import type { Edit, TerrainParams } from '../terrain.js';
import { classify, valueNoise } from './biomes.js';
import { climate, kmPerUnit, latitudes, oceanMask } from './climate.js';
import { decorate } from './decor.js';
import { buildGrid } from './grid.js';
import { heightmap, plates } from './heightmap.js';
import { erode, hydrology } from './hydrology.js';
import { landmarks } from './landmarks.js';
import { stats } from './stats.js';
import { biomes, defaultPlane, type BiomeDef, type Climate, type Grid, type Plane, type World } from './types.js';

export * from './types.js';
export { buildGrid, cellsNear, cellsInPolygon, findCell, flood, linePath } from './grid.js';
import { flood } from './grid.js';
export { biomeIds } from './biomes.js';
export { planePresets, type PlanePreset } from './planes.js';
export { isPlane, isShape, defaultShape } from '../terrain.js';
export { render, outline, outerBoundary, borders, type Layers } from './render.js';

/** Heights (metres) for a new map. Stored as an asset so every machine sees the same land. */
export function generateHeights(p: TerrainParams): Float32Array {
  const g = buildGrid(p.seed, p.cells);
  const { h } = heightmap(g, p.seed, p.template, p.sea), s = p.shape;
  if (s) {
    // Land only, and never below 1 m, so coastlines stay where the template put them.
    for (let i = 0; i < g.n; i++) {
      if (h[i]! <= 0) continue;
      const bumps = s.rough ? (s.rough / 100) * 1800 * (valueNoise(g.x[i]!, g.y[i]!, 40, p.seed) + 0.5 * valueNoise(g.x[i]!, g.y[i]!, 13, p.seed ^ 9) - 0.75) : 0;
      h[i] = Math.max(1, Math.min(8800, (h[i]! * s.peaks) / 100 + bumps));
    }
  }
  erode(g, h, s ? Math.round((3 * s.erosion) / 100) : 3);
  return h;
}

export async function packHeights(h: Float32Array) {
  const bytes = new Uint8Array(h.length * 2),
    view = new DataView(bytes.buffer);
  h.forEach((v, i) => view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(v))), true));
  return new Uint8Array(
    await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
  );
}
export async function unpackHeights(bytes: Uint8Array, n: number) {
  const raw = new Uint8Array(n * 2),
    reader = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (length + value.length > raw.length) {
      await reader.cancel();
      throw Error('Oversized terrain asset');
    }
    raw.set(value, length);
    length += value.length;
  }
  if (length !== raw.length) throw Error('Incomplete terrain asset');
  const view = new DataView(raw.buffer);
  return Float32Array.from({ length: n }, (_, i) => view.getInt16(i * 2, true));
}

const step = 250;
/** Replays region edits over heights in place; returns what the later stages need. */
export function applyEdits(h: Float32Array, edits: Edit[]) {
  const n = h.length, overrides = new Uint8Array(n).fill(255), dT = new Float32Array(n), dP = new Float32Array(n).fill(1),
    block = new Uint8Array(n), paths: number[][] = [], marks: Edit[] = [];
  for (const e of edits) {
    if (e.tool === 'River') { paths.push(e.cells.filter((i) => i < n)); continue; }
    if (e.tool === 'Landmark' || e.tool === 'Remove landmark') { marks.push(e); continue; }
    for (const i of e.cells) {
      if (i >= n) continue;
      const z = h[i]!;
      if (e.tool === 'Raise') h[i] = z + step;
      else if (e.tool === 'Lower') h[i] = z - step;
      else if (e.tool === 'Land') h[i] = Math.max(z, 20);
      else if (e.tool === 'Water') h[i] = Math.min(z, -20);
      else if (e.tool === 'Height') h[i] = e.value!;
      else if (e.tool === 'Temperature') dT[i] = dT[i]! + e.value!;
      else if (e.tool === 'Rainfall') dP[i] = dP[i]! * Math.max(0, 1 + e.value! / 100);
      else if (e.tool === 'No river') block[i] = 1;
      else overrides[i] = e.tool === 'Biome' ? e.biome! : 255;
    }
  }
  return { overrides, dT, dP, block, paths, marks };
}

/** Built-in biomes with the plane's renames and recolours, then its custom biomes. */
export function biomeTable(plane: Plane): BiomeDef[] {
  const table = biomes.map((b) => ({ ...b }));
  for (const l of plane.looks) Object.assign(table[l.biome]!, l.name && { name: l.name }, l.color && { color: l.color });
  return [...table, ...plane.custom.map(({ name, color, texture, density, icons }) => ({ name, color, texture, density, icons }))];
}

/** Everything derived from stored heights + edits + climate offsets. Never stored. */
export function derive(
  p: TerrainParams, base: Float32Array, edits: Edit[], c: Climate, g: Grid = buildGrid(p.seed, p.cells), plane: Plane = defaultPlane,
): World {
  if (base.length !== g.n) throw Error('Terrain asset does not match its grid');
  const h = Float32Array.from(base),
    { overrides, dT, dP, block, paths, marks } = applyEdits(h, edits),
    km = kmPerUnit(p.north, p.south),
    ocean = oceanMask(g, h),
    lat = latitudes(g, p.north, p.south),
    air = climate(g, h, ocean.water, ocean.coast, lat, km, c, dT, dP, plane.seasons / 100),
    { qMin, ...flow } = hydrology(g, h, ocean.water, air.temp, air.prec, km, plane.rivers / 100, block);
  handRivers(g, flow, paths, qMin);
  const land = () => new Uint8Array(g.n);
  const w: World = {
    grid: g, h, plates: plates(g, p.seed, h), coast: ocean.coast, lat, ...air, ...flow,
    biome: land(), relief: land(), fertility: land(), fauna: land(), humidity: land(), rainfall: land(),
    landmarks: [], icons: [], kmPerUnit: km, table: biomeTable(plane), plane,
  };
  classify(w, overrides);
  stats(w);
  landmarks(w, p.seed, plane.landmarks / 100);
  for (const e of marks) {
    const cells = new Set(e.cells);
    w.landmarks = w.landmarks.filter((m) => !cells.has(m.cell));
    if (e.tool === 'Landmark' && e.cells[0]! < g.n) w.landmarks.push({ cell: e.cells[0]!, kind: 'Landmark', ...e.landmark! });
  }
  decorate(w, p.seed);
  return w;
}

/** The connected patch under cell i, for fill selection: same water body, or same biome on land. */
export function patch(w: Pick<World, 'grid' | 'water' | 'lake' | 'biome'>, i: number) {
  const { water, lake, biome } = w;
  if (water[i] === 1) return flood(w.grid, i, (j) => water[j] === 1);
  if (water[i] === 2) return flood(w.grid, i, (j) => lake[j] === lake[i]);
  return flood(w.grid, i, (j) => water[j] === 0 && biome[j] === biome[i]);
}

/** Hand-drawn rivers: drawn on land as given, carrying at least the river threshold. */
function handRivers(g: Grid, f: Pick<World, 'water' | 'q' | 'rivers' | 'river'>, paths: number[][], qMin: number) {
  const floor = Number.isFinite(qMin) ? qMin : 10;
  for (const path of paths) {
    const end = path.findIndex((i) => f.water[i] !== 0), cells = end < 0 ? path : path.slice(0, end);
    if (cells.length < 2) continue;
    const id = f.rivers.length;
    let q = floor;
    cells.forEach((i, k) => {
      q = Math.max(q, f.q[i]!, floor * (1 + k / 20));
      f.q[i] = q;
      if (f.river[i]! < 0) f.river[i] = id;
    });
    f.rivers.push({ cells, order: 1, mouth: end < 0 ? -1 : path[end]! });
  }
}
