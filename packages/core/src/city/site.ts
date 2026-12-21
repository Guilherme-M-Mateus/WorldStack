import { findCell } from '../geo/grid.js';
import { biomes, type World } from '../geo/types.js';
import { project } from './geometry.js';
import type { Point, Site } from './types.js';

export function defaultSite(): Site {
  return { elevation: 0, relief: 0, slope: 0, downhill: 0, biome: 'Grassland', temp: 10, rain: 800, fertility: 6 };
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function siteAt(w: World, x: number, y: number): Site {
  const g = w.grid, i = findCell(g, x, y);
  const angle = (a: number, b: number) => Math.atan2(g.y[b]! - g.y[a]!, g.x[b]! - g.x[a]!);
  const distance = (j: number) => Math.hypot(g.x[j]! - g.x[i]!, g.y[j]! - g.y[i]!);
  const near = [...g.adj.subarray(g.start[i], g.start[i + 1])].sort((a, b) => distance(a) - distance(b));
  let slope = 0, downhill = 0;
  for (const j of near) {
    const grade = (w.h[i]! - w.h[j]!) / (distance(j) * w.kmPerUnit * 1000);
    if (grade > slope) { slope = grade; downhill = angle(i, j); }
  }
  const id = w.biome[i]!, custom = w.plane.custom[id - biomes.length];
  const replaced = custom?.replaces;
  const nearest = near.map(j => w.biome[j]!).find(b => replaced?.includes(b));
  const biome = biomes[id] ?? biomes[nearest ?? replaced?.[0] ?? -1];
  const site: Site = { elevation: clamp(w.h[i]!, -11000, 9000), relief: w.relief[i] as Site['relief'],
    slope: Math.min(35, Math.atan(slope) * 180 / Math.PI), downhill, biome: biome?.name ?? 'Grassland',
    temp: clamp(w.temp[i]!, -60, 60), rain: clamp(w.prec[i]!, 0, 20000), fertility: Math.max(1, w.fertility[i]!) };
  const water = near.find(j => w.water[j]) ?? (w.water[i] ? i : undefined);
  if (water !== undefined) site.coast = { angle: angle(i, water), offset: .5, kind: w.water[water] === 2 ? 'lake' : 'sea' };
  const r = [i, ...near].find(j => w.river[j]! >= 0);
  if (r !== undefined) {
    const { cells, mouth } = w.rivers[w.river[r]!]!, k = cells.indexOf(r);
    const flow = angle(cells[k - 1] ?? r, cells[k + 1] ?? (mouth >= 0 ? mouth : r));
    site.river = { angle: flow, width: clamp(4 * Math.sqrt(w.q[r]!), 1, 3000),
      offset: i === r ? 0 : Math.sin(angle(i, r) - flow) < 0 ? -.6 : .6 };
  }
  return site;
}

/** Find the two arms around the closest approach, ignoring bends inside the pin radius. */
export function roadsAt(paths: { coordinates: [number, number][] }[], x: number, y: number,
  width: number, height: number, radius: number): Site['roads'] {
  const roads: NonNullable<Site['roads']> = [];
  for (const { coordinates } of paths) {
    const points = coordinates.map(([u,v]):Point => [(u-x)*width,(v-y)*height]);
    let best = radius, index = -1;
    for (let i=1;i<points.length;i++) {
      const d = Math.hypot(...project([0,0],points[i-1]!,points[i]!));
      if (d<=best) { best=d; index=i; }
    }
    if (index<0) continue;
    for (const step of [-1,1]) {
      let i=step<0?index-1:index;
      while (points[i] && Math.hypot(...points[i]!)<=radius) i+=step;
      const p=points[i];
      if (!p) continue;
      const angle=Math.atan2(p[1],p[0]);
      if (roads.every(r=>Math.cos(r.angle-angle)<Math.cos(25*Math.PI/180))) roads.push({angle,kind:'road'});
      if (roads.length===8) return roads;
    }
  }
  return roads;
}
