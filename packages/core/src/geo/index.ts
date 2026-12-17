import type { Edit, TerrainParams } from '../terrain.js';
import { classify } from './biomes.js';
import { climate, kmPerUnit, latitudes, oceanMask } from './climate.js';
import { decorate } from './decor.js';
import { buildGrid } from './grid.js';
import { heightmap, plates } from './heightmap.js';
import { erode, hydrology } from './hydrology.js';
import { landmarks } from './landmarks.js';
import { stats } from './stats.js';
import type { Climate, Grid, World } from './types.js';

export * from './types.js';
export { buildGrid, cellsNear, findCell } from './grid.js';
export { render, outline, borders, type Layers } from './render.js';

/** Heights (metres) for a new map. Stored as an asset so every machine sees the same land. */
export function generateHeights(p: TerrainParams): Float32Array {
  const g = buildGrid(p.seed, p.cells);
  const { h } = heightmap(g, p.seed, p.template, p.sea);
  erode(g, h);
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
/** Replays region edits over heights in place; returns biome overrides (255 = none). */
export function applyEdits(h: Float32Array, edits: Edit[]) {
  const overrides = new Uint8Array(h.length).fill(255);
  for (const e of edits)
    for (const i of e.cells) {
      if (i >= h.length) continue;
      const z = h[i]!;
      if (e.tool === 'Raise') h[i] = z + step;
      else if (e.tool === 'Lower') h[i] = z - step;
      else if (e.tool === 'Land') h[i] = Math.max(z, 20);
      else if (e.tool === 'Water') h[i] = Math.min(z, -20);
      else overrides[i] = e.tool === 'Biome' ? e.biome! : 255;
    }
  return overrides;
}

/** Everything derived from stored heights + edits + climate offsets. Never stored. */
export function derive(p: TerrainParams, base: Float32Array, edits: Edit[], c: Climate, g: Grid = buildGrid(p.seed, p.cells)): World {
  if (base.length !== g.n) throw Error('Terrain asset does not match its grid');
  const h = Float32Array.from(base),
    overrides = applyEdits(h, edits),
    km = kmPerUnit(p.north, p.south),
    ocean = oceanMask(g, h),
    lat = latitudes(g, p.north, p.south),
    air = climate(g, h, ocean.water, ocean.coast, lat, km, c),
    flow = hydrology(g, h, ocean.water, air.temp, air.prec, km);
  const land = () => new Uint8Array(g.n);
  const w: World = {
    grid: g, h, plates: plates(g, p.seed, h), coast: ocean.coast, lat, ...air, ...flow,
    biome: land(), relief: land(), fertility: land(), fauna: land(), humidity: land(), rainfall: land(),
    landmarks: [], icons: [], kmPerUnit: km,
  };
  classify(w, overrides);
  stats(w);
  landmarks(w, p.seed);
  decorate(w, p.seed);
  return w;
}
