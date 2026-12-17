import { expect, it } from 'vitest';
import { biomes, buildGrid, derive, generateHeights, packHeights, render, unpackHeights } from '../src/geo/index.js';
import type { TerrainParams } from '../src/index.js';

const params: TerrainParams = { version: 2, seed: 4242, cells: 10000, template: 'Continents', sea: 50, north: 60, south: 10 };

it('generates, stores and derives a whole world that follows its own rules', async () => {
  const h = generateHeights(params);
  const stored = await unpackHeights(await packHeights(h), h.length);
  expect(stored.every((z, i) => z === Math.round(h[i]!))).toBe(true);
  await expect(unpackHeights(await packHeights(h), h.length - 1)).rejects.toThrow();
  const w = derive(params, stored, [], { temperature: 0, humidity: 0 });
  const again = derive(params, stored, [], { temperature: 0, humidity: 0 });
  expect(again.biome).toEqual(w.biome);
  expect(again.icons).toEqual(w.icons);
  let land = 0;
  for (let i = 0; i < w.grid.n; i++) {
    if (w.water[i]) {
      expect(w.biome[i]).toBe(255);
      continue;
    }
    land++;
    expect(w.biome[i]).toBeLessThan(biomes.length);
    for (const s of [w.fertility, w.fauna, w.humidity, w.rainfall]) expect(s[i]).toBeGreaterThanOrEqual(1), expect(s[i]).toBeLessThanOrEqual(10);
  }
  expect(land / w.grid.n).toBeGreaterThan(0.15);
  expect(w.rivers.length).toBeGreaterThan(5);
  // Every river ends in or just before the sea or a lake, in a closed basin, off the map edge, or at its confluence with a bigger river.
  for (const [k, r] of w.rivers.entries()) {
    const end = r.cells.at(-1)!;
    const next = w.to[end]!;
    expect(w.water[end] !== 0 || w.lake[end]! >= 0 || next === -1 || w.water[next] !== 0 || w.lake[next]! >= 0 || w.river[end] !== k || (r.mouth >= 0 && w.lake[r.mouth]! >= 0), JSON.stringify({ k, n: r.cells.length, end, next, mouth: r.mouth, wn: w.water[next], ln: w.lake[next], we: w.water[end], h: w.h[end], hn: w.h[next], rn: w.river[next] })).toBe(true);
  }
  expect(w.landmarks.length).toBeLessThanOrEqual(Math.max(3, Math.round(land / 2500)));
  expect(new Set(w.biome).size).toBeGreaterThan(8);
  // Edits replay deterministically and change the land.
  const raised = derive(params, stored, [{ tool: 'Water', cells: [...w.biome.keys()].filter((i) => !w.water[i]).slice(0, 200) }], { temperature: 0, humidity: 0 });
  expect(raised.water.filter((v) => v).length).toBeGreaterThan(w.water.filter((v) => v).length);
  const layers = render(w);
  for (const [name, svg] of Object.entries(layers)) expect(svg, name).not.toContain('NaN');
  expect(buildGrid(params.seed, params.cells).n).toBe(w.grid.n);
});
