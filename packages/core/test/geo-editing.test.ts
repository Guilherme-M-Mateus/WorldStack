import { expect, it } from 'vitest';
import { biomeIds, biomes, buildGrid, cellsInPolygon, defaultPlane, derive, generateHeights, linePath, patch, planePresets, render } from '../src/geo/index.js';
import * as C from '../src/index.js';

const params: C.TerrainParams = { version: 2, seed: 4242, cells: 10000, template: 'Continents', sea: 50, north: 60, south: 10 };
const h = generateHeights(params), g = buildGrid(params.seed, params.cells), still = { temperature: 0, humidity: 0 };
const w = derive(params, h, [], still, g);
const land = [...w.biome.keys()].filter((i) => !w.water[i]);

it('sets heights, local climate and blocks rivers by edit', () => {
  const cells = land.slice(0, 50);
  const e = derive(params, h, [
    { tool: 'Height', cells, value: 1234 },
    { tool: 'Temperature', cells, value: 10 },
    { tool: 'Rainfall', cells, value: -50 },
  ], still, g);
  for (const i of cells) expect(e.h[i]).toBe(1234);
  const other = land.find((i) => !cells.includes(i) && Math.abs(e.h[i]! - w.h[i]!) < 1)!;
  expect(e.temp[other]).toBeCloseTo(w.temp[other]!, 0);
  const flat = derive(params, h, [{ tool: 'Height', cells, value: 1234 }], still, g);
  for (const i of cells) expect(e.temp[i]).toBeGreaterThan(flat.temp[i]! + 9);
  for (const i of cells) expect(e.prec[i]).toBeCloseTo(flat.prec[i]! / 2, 0);
  const wet = w.river.findIndex((r) => r >= 0);
  const blocked = derive(params, h, [{ tool: 'No river', cells: [wet] }], still, g);
  expect(blocked.river[wet]).toBe(-1);
});

it('draws hand rivers and places, replaces and removes landmarks', () => {
  const a = land.find((i) => w.coast[i]! > 6 && w.river[i]! < 0)!, sea = w.water.indexOf(1);
  const path = linePath(g, a, land.find((i) => w.coast[i] === 1)!);
  const e = derive(params, h, [{ tool: 'River', cells: path }, { tool: 'Landmark', cells: [a], landmark: { name: 'Gate of Dawn', text: 'A portal.', icon: 'k-stones' } }], still, g);
  expect(e.river[a]).toBeGreaterThanOrEqual(0);
  expect(e.rivers.at(-1)!.cells[0]).toBe(a);
  expect(e.landmarks.find((m) => m.cell === a)).toMatchObject({ kind: 'Landmark', name: 'Gate of Dawn', icon: 'k-stones' });
  expect(render(e).landmarks).toContain('Gate of Dawn');
  const gone = derive(params, h, [{ tool: 'Remove landmark', cells: w.landmarks.map((m) => m.cell) }], still, g);
  expect(gone.landmarks).toEqual([]);
  expect(sea).toBeGreaterThanOrEqual(0);
});

it('applies plane looks, custom biomes, river and landmark abundance', () => {
  const plane: C.Plane = {
    ...defaultPlane, rivers: 0, landmarks: 300,
    looks: [{ biome: biomeIds.grass, name: 'Bloom meadow', color: '#aabbcc' }],
    custom: [{ name: 'Glass waste', color: '#ddeeff', texture: 'sand', density: 0.2, icons: [['k-stones', 1]], height: [800, 9000] }],
  };
  expect(C.isPlane(plane)).toBe(true);
  const e = derive(params, h, [], still, g, plane);
  expect(e.table[biomeIds.grass]).toMatchObject({ name: 'Bloom meadow', color: '#aabbcc' });
  expect(e.table[biomes.length]!.name).toBe('Glass waste');
  for (const i of land) if (e.h[i]! >= 800) expect(e.biome[i]).toBe(biomes.length);
  expect(e.rivers.length).toBe(0);
  expect(e.landmarks.length).toBeGreaterThan(w.landmarks.length);
  const painted = derive(params, h, [{ tool: 'Biome', cells: land.slice(0, 5), biome: biomes.length }], still, g, plane);
  expect(painted.biome[land[0]!]).toBe(biomes.length);
  const without = derive(params, h, [{ tool: 'Biome', cells: land.slice(0, 5), biome: biomes.length }], still, g);
  expect(without.biome[land[0]!]).toBeLessThan(biomes.length); // a deleted custom biome falls back
});

it('ships valid plane presets and shape knobs', () => {
  for (const p of planePresets) {
    expect(C.isPlane(p.plane), p.plane.name).toBe(true);
    expect(C.isClimate(p.climate)).toBe(true);
    if (p.shape) expect(C.isShape(p.shape)).toBe(true);
  }
  const tall = generateHeights({ ...params, shape: { peaks: 200, rough: 50, erosion: 0 } });
  expect(Math.max(...tall)).toBeGreaterThan(Math.max(...h));
  for (let i = 0; i < h.length; i++) expect(tall[i]! > 0).toBe(h[i]! > 0 || tall[i]! > 0); // coastline only from the template
  expect(C.isTerrain({ ...params, shape: { peaks: 200, rough: 50, erosion: 0 }, kind: 'terrain', hash: 'c'.repeat(64) })).toBe(true);
  expect(C.isTerrain({ ...params, shape: { peaks: 900, rough: 50, erosion: 0 }, kind: 'terrain', hash: 'c'.repeat(64) })).toBe(false);
});

it('selects patches and polygons', () => {
  const i = land[0]!, p = patch(w, i);
  expect(p).toContain(i);
  for (const j of p) expect(w.biome[j]).toBe(w.biome[i]);
  const box = cellsInPolygon(g, [[0, 0], [400, 0], [400, 300], [0, 300]]);
  expect(box.length).toBeGreaterThan(0);
  for (const j of box) expect(g.x[j]! <= 400 && g.y[j]! <= 300).toBe(true);
});

it('validates the new edits', () => {
  expect(C.isEdit({ tool: 'Height', cells: [1], value: 500 })).toBe(true);
  expect(C.isEdit({ tool: 'Height', cells: [1] })).toBe(false);
  expect(C.isEdit({ tool: 'Temperature', cells: [1], value: 99 })).toBe(false);
  expect(C.isEdit({ tool: 'River', cells: [1] })).toBe(false);
  expect(C.isEdit({ tool: 'Landmark', cells: [1, 2], landmark: { name: 'X', text: '', icon: 'k-stones' } })).toBe(false);
  expect(C.isEdit({ tool: 'Landmark', cells: [1], landmark: { name: 'X', text: '', icon: 'nope' } })).toBe(false);
  expect(C.isEdit({ tool: 'Biome', cells: [1], biome: biomes.length + 5 })).toBe(true);
  expect(C.isPlane({ ...defaultPlane, seaColor: 'red' })).toBe(false);
  expect(C.isPlane({ ...defaultPlane, custom: [{ name: 'X', color: '#000000', texture: 'sand', density: 1, icons: [['bad', 1]] }] })).toBe(false);
});
