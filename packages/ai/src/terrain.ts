// packages/ai/src/terrain.ts
import type * as Y from 'yjs';
import * as C from '@worldstack/core';
import { H, W, buildGrid, cellsInPolygon, cellsNear, derive, findCell, linePath, outerBoundary, patch, unpackHeights, type World } from '@worldstack/core/geo';

export type Terrain = { base: C.TerrainBase; edits: C.Edit[]; climate: C.Climate; plane: C.Plane };

export function terrainOf(doc: Y.Doc): Terrain | null {
  const map = doc.getMap('map');
  const base = map.get('base');
  if (!C.isTerrain(base)) return null;
  const climate = map.get('climate');
  const plane = map.get('plane');
  return { base, edits: doc.getArray('strokes').toArray().filter(C.isEdit), climate: C.isClimate(climate) ? climate : C.defaultClimate, plane: C.isPlane(plane) ? plane : C.defaultPlane };
}

// shortcut: derives on the calling thread and remembers the last few worlds; move to a worker if large maps stall the UI.
const cache = new Map<string, Promise<World>>();
export function terrainWorld(t: Terrain, readAsset: (hash: string) => Promise<Uint8Array>): Promise<World> {
  const last = t.edits.at(-1);
  const key = JSON.stringify([t.base, t.climate, t.plane, t.edits.length, last?.tool, last?.cells.length, last?.cells[0]]);
  let world = cache.get(key);
  if (!world) {
    world = (async () => {
      const g = buildGrid(t.base.seed, t.base.cells);
      return derive(t.base, await unpackHeights(await readAsset(t.base.hash), g.n), t.edits, t.climate, g, t.plane);
    })();
    world.catch(() => cache.delete(key));
    cache.set(key, world);
    if (cache.size > 4) cache.delete(cache.keys().next().value!);
  }
  return world;
}

const round = (v: number) => +v.toFixed(3);
export const cellAt = (w: World, x: number, y: number) => findCell(w.grid, x * W, y * H);
export const pointOf = (w: World, i: number): [number, number] => [round(w.grid.x[i]! / W), round(w.grid.y[i]! / H)];
/** Cells within `radius` (fraction of map width) of a fractional point. */
export const cellsAround = (w: World, x: number, y: number, radius: number) =>
  cellsNear(w.grid, x * W, y * H, Math.max(radius * W, w.grid.spacing / 2));

/** A preset name or a (possibly partial) plane object, with built-in biomes given by name or id. */
export function resolvePlane(v: unknown): { plane: C.Plane; preset?: C.PlanePreset } {
  const names = C.planePresets.map(p => p.plane.name);
  if (typeof v === 'string') {
    const preset = C.planePresets.find(p => p.plane.name.toLowerCase() === v.trim().toLowerCase());
    if (!preset) throw new Error(`unknown plane preset; use ${names.join(', ')} or a plane object`);
    return { plane: preset.plane, preset };
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`plane must be a preset name (${names.join(', ')}) or an object`);
  const o = v as Record<string, unknown>;
  const id = (b: unknown) => typeof b === 'string' ? C.biomes.findIndex(x => x.name.toLowerCase() === b.trim().toLowerCase()) : b;
  const list = (a: unknown) => (Array.isArray(a) ? a : []) as Record<string, unknown>[];
  const plane = { ...C.defaultPlane, ...o,
    looks: list(o.looks).map(l => ({ ...l, biome: id(l?.biome) })),
    custom: list(o.custom).map(b => ({ ...b, ...(Array.isArray(b?.replaces) && { replaces: b.replaces.map(id) }) })) };
  if (!C.isPlane(plane)) throw new Error(`invalid plane: names up to 60 chars, colours #rrggbb, seasons 0-300, rivers and landmarks 0-400, at most ${C.customLimit} custom biomes (name, colour, texture one of ${C.textures.join('/')}, density 0-5, up to 8 icons [sprite, weight], optional temp, rain, height [min, max] and replaces)`);
  return { plane };
}

/** Cells an edit item selects: a brush { x, y, radius }, { fill: [x, y] }, { polygon: [[x, y], …] } or { region: key } (fractions). */
export function areaCells(w: World, item: unknown, region: (key: string) => C.MapPoint[] | undefined): number[] {
  const o = item as Record<string, unknown>;
  const pair = (p: unknown): [number, number] => {
    if (!Array.isArray(p) || p.length !== 2 || p.some(n => typeof n !== 'number' || !(n >= 0 && n <= 1))) throw new Error('points must be [x, y] pairs between 0 and 1');
    return [p[0], p[1]];
  };
  const poly = (pts: C.MapPoint[]) => {
    if (pts.length < 3) throw new Error('a polygon needs at least 3 points');
    return cellsInPolygon(w.grid, pts.map(([x, y]) => [x * W, y * H]));
  };
  let cells: number[];
  if (o.fill !== undefined) { const [x, y] = pair(o.fill); cells = patch(w, cellAt(w, x, y)); }
  else if (o.polygon !== undefined) {
    if (!Array.isArray(o.polygon)) throw new Error('polygon must be an array of [x, y] points');
    cells = poly(o.polygon.map(pair));
  } else if (o.region !== undefined) {
    const pts = typeof o.region === 'string' ? region(o.region) : undefined;
    if (!pts) throw new Error('region must be the key of a region or territory from read_map');
    cells = poly(pts);
  } else {
    const x = o.x, y = o.y, r = o.radius;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof r !== 'number' || x < 0 || x > 1 || y < 0 || y > 1 || r < 0.005 || r > 0.25)
      throw new Error('give one area: { x, y, radius } (x, y 0 to 1, radius 0.005 to 0.25), fill, polygon or region');
    cells = cellsAround(w, x, y, r);
  }
  if (!cells.length) throw new Error('the area covers no cells');
  return cells;
}

/** A source-to-mouth cell path through fractional points; consecutive duplicates are dropped. */
export function riverPath(w: World, points: unknown): number[] {
  if (!Array.isArray(points) || points.length < 2) throw new Error('points must be at least 2 [x, y] pairs');
  const path: number[] = [];
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== 2 || p.some(n => typeof n !== 'number' || !(n >= 0 && n <= 1))) throw new Error('points must be [x, y] pairs between 0 and 1');
    const cell = cellAt(w, p[0], p[1]);
    for (const c of path.length ? linePath(w.grid, path.at(-1)!, cell) : [cell]) if (c !== path.at(-1)) path.push(c);
  }
  if (path.length < 2) throw new Error('the river points fall in one cell; spread them out');
  if (path.length > 4096) throw new Error('river too long; split it into several shorter rivers');
  return path;
}

/** What a cell is, like the hover text on the map. */
export function describeCell(w: World, i: number) {
  const water = w.water[i] === 1 ? w.plane.sea : w.water[i] === 2 ? (w.lakes[w.lake[i]!]?.salty ? 'salt ' : '') + w.plane.lake : null;
  const mark = w.landmarks.find(m => m.cell === i);
  return {
    terrain: water ?? w.table[w.biome[i]!]?.name ?? 'land',
    elevation_m: Math.round(w.h[i]!),
    temperature_c: Math.round(w.temp[i]!),
    precipitation_mm: Math.round(w.prec[i]!),
    ...(!water && { relief: ['plain', 'hill', 'mountain'][w.relief[i]!], fertility: w.fertility[i], fauna: w.fauna[i] }),
    ...(w.river[i]! >= 0 && { river: true }),
    ...(mark && { landmark: `${mark.name}: ${mark.text}` }),
  };
}

/** A compact overview: size, biome shares, rivers and lakes, and named landmarks. */
export function summary(w: World, hidden: (x: number, y: number) => boolean) {
  const counts = new Map<number, number>();
  let land = 0;
  for (let i = 0; i < w.grid.n; i++) if (!w.water[i]) { land++; counts.set(w.biome[i]!, (counts.get(w.biome[i]!) ?? 0) + 1); }
  return {
    plane: w.plane.name, ...(w.plane.custom.length && { custom_biomes: w.plane.custom.map(b => b.name) }),
    width_km: Math.round(W * w.kmPerUnit), height_km: Math.round(H * w.kmPerUnit),
    land_percent: Math.round((land / w.grid.n) * 100),
    biomes: [...counts].sort((a, b) => b[1] - a[1]).map(([b, n]) => ({ name: w.table[b]?.name, percent: +((n / land) * 100).toFixed(1) })),
    rivers: w.rivers.length, lakes: w.lakes.filter(l => !l.dry).length,
    landmarks: w.landmarks.flatMap(({ cell, kind, name, text }) => {
      const [x, y] = pointOf(w, cell);
      return hidden(x, y) ? [] : [{ name, kind, text, x, y }];
    }).slice(0, 200),
  };
}

/** Ray-casting point-in-polygon over fractional points. */
export function inside([x, y]: C.MapPoint, poly: C.MapPoint[]) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Validate new proposals without invalidating existing hand-drawn maps. */
export function areaPoints(points: C.MapPoint[], snap?: string, world?: World) {
  if (points.length > 1 && points[0]!.every((v, i) => v === points.at(-1)![i])) points.pop();
  if (points.length < 3 || points.length > 4096 || new Set(points.map(String)).size !== points.length)
    throw new Error('Use 3 to 4096 distinct vertices in perimeter order.');
  const turn = ([x, y]: C.MapPoint, b: C.MapPoint, c: C.MapPoint) =>
    (b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x);
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    area += a[0] * b[1] - a[1] * b[0];
    for (let j = i + 2; j < points.length; j++) {
      if (!i && j === points.length - 1) continue;
      const c = points[j]!, d = points[(j + 1) % points.length]!;
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
          Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
      if (turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0)
        throw new Error(`Edges ${i + 1} and ${j + 1} cross. Walk the perimeter in order.`);
    }
  }
  if (Math.abs(area) < 1e-12) throw new Error('The polygon has no area.');
  if (!snap) return points;
  if (!world || (snap !== 'land' && snap !== 'water')) throw new Error('Use snap land or water only on generated terrain.');
  const { grid, water } = world;
  const mask = water.map((v, i) => Number((v === 0) === (snap === 'land') && inside([grid.x[i]! / W, grid.y[i]! / H], points)));
  const ring = outerBoundary(grid, i => !!mask[i]);
  if (!ring.length) throw new Error(`No ${snap} cells inside this polygon. Check the bounds.`);
  if (ring.length > 4096) throw new Error('Boundary too detailed. Split the area into smaller polygons.');
  return ring;
}
