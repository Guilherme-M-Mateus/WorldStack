import { it, expect } from 'vitest';
import * as Y from 'yjs';
import * as C from '../src/index.js';
import {
  generate,
  weather,
  derive,
  render,
  pack,
  unpack,
  replay,
  river,
  sea,
  classify,
  trace,
} from '../src/terrain-v1.js';

const params: C.TerrainParams = {
  version: 1,
  width: 512,
  seed: 1234,
  template: 'Continent',
  sea: 50,
  roughness: 50,
  erosion: true,
  north: 75,
  south: -65,
};
const field = generate(params);
const t = derive(field, params, C.defaultClimate);
it('locks the generator, hydrology, biomes and renderer to v1', async () => {
  const pixels = render(t, 512, C.biomes, true);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', pixels.buffer));
  expect(Array.from(digest, (x) => x.toString(16).padStart(2, '0')).join('')).toBe(
    'a291e72673abbaa1d0676673d8197ce524d7e9978ed5f3ce15451d03d2653ce6',
  );
});
it('routes river cells down the filled surface to water without cycles', () => {
  let rivers = 0,
    lakes = 0;
  for (let i = 0; i < t.height.length; i++) {
    if (t.lake[i]) lakes++;
    if (!river(t, i)) continue;
    rivers++;
    let j = i;
    while (river(t, j)) {
      const k = t.to[j]!;
      if (k < 0 || t.surface[k]! >= t.surface[j]! || t.flow[k]! <= t.flow[j]!)
        throw Error('Invalid drainage at ' + j);
      j = k;
    }
    if (t.height[j]! > sea && !t.lake[j]) throw Error('River ends on land');
  }
  expect(rivers).toBeGreaterThan(0);
  expect(lakes).toBeGreaterThan(0);
  expect(trace(t, 512, t.lake.indexOf(1)).length).toBeGreaterThanOrEqual(4);
  expect(
    trace(
      t,
      512,
      t.flow.findIndex((_, i) => river(t, i)),
    ).length,
  ).toBeGreaterThanOrEqual(2);
});
it('covers every climate even with edited biome thresholds', () => {
  for (let temp = -120; temp <= 80; temp++)
    for (let rain = 0; rain <= 10000; rain += 10) {
      if (!C.biomes[classify(C.biomes, temp, rain, 300, false)]) throw Error('Unclassified');
    }
  expect(C.isBiomes(C.biomes)).toBe(true);
  expect(C.isBiomes(C.biomes.map((b) => ({ ...b, minRain: 2 })))).toBe(false);
});
it('replays concurrent edits in Yjs order and preserves them in a checkpoint', async () => {
  const index = new Y.Doc();
  C.initWorld(index, { name: 'Valley' });
  const type = C.ensureMapType(index),
    { doc, entry } = C.createEntity(index, type.id, 'Coast');
  const hash = 'a'.repeat(64),
    base = { ...params, kind: 'terrain', hash };
  doc.getMap('map').set('base', base);
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const op: C.Stroke = { tool: 'Raise', points: [65000, 65001], radius: 7, biome: 2 };
  doc.getArray('strokes').push([op]);
  peer.getArray('strokes').push([
    { ...op, tool: 'Smooth' },
    { ...op, tool: 'Biome' },
  ]);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  expect(C.checkEntityDoc(peer, entry.id)).toEqual([]);
  expect(C.imageHashes(doc, type)).toEqual(new Set([hash]));
  const apply = (d: Y.Doc) => replay(structuredClone(field), 512, d.getArray<C.Stroke>('strokes').toArray());
  const a = apply(doc),
    b = apply(peer);
  expect(a.paint[65000]).toBe(3);
  const bytes = await pack(a);
  expect(bytes).toEqual(await pack(b));
  const copy = await unpack(bytes, 512);
  expect(copy.height.every((z, i) => a.height[i] === z && a.paint[i] === copy.paint[i])).toBe(true);
  await expect(unpack(bytes, 256)).rejects.toThrow();
  doc.getArray('strokes').push([{ ...op, radius: 10000 }]);
  expect(C.checkEntityDoc(doc, entry.id)).toContain('Invalid terrain strokes');
  expect(C.isMapBase({ ...base, version: 2 })).toBe(false);
});
it('mirrors terrain without erasing concurrent edits and invalidates reordered checkpoints', async () => {
  const index = new Y.Doc();
  C.initWorld(index, { name: 'Valley' });
  const type = C.ensureMapType(index),
    { doc } = C.createEntity(index, type.id, 'Coast');
  const hash = 'c'.repeat(64),
    base = { ...params, kind: 'terrain', hash };
  const ctx = C.mirrorContext(index),
    op: C.Stroke = { tool: 'Raise', points: [65000], radius: 7, biome: 2 };
  const file = { base, climate: C.defaultClimate, strokes: [op], pins: [] };
  expect(C.applyMapSidecar(ctx, doc, undefined, file)).toEqual([]);
  const written = C.parseMapSidecar(C.mapSidecar(ctx, doc));
  expect(written.strokes).toEqual([op]);
  expect(written.climate).toEqual(C.defaultClimate);
  const next: C.Stroke = { ...op, tool: 'Lower' };
  doc.getArray('strokes').push([next]);
  expect(C.applyMapSidecar(ctx, doc, written, { ...file, strokes: [] })).toContain(
    'Terrain changed while editing the map file',
  );
  expect(doc.getArray('strokes').length).toBe(2);
  expect(await C.strokeDigest(hash, [op, next])).not.toBe(await C.strokeDigest(hash, [next, op]));
});

it('uses the sketch and wind direction, including the lee side of a ridge', () => {
  const p = { ...params, template: 'Sketch', erosion: false } as const;
  const mask = new Uint8Array(256 * 128);
  const mid = 128 * p.width + 256;
  const ocean = generate(p, mask);
  mask[64 * 256 + 128] = 1;
  expect(generate(p, mask).height[mid]!).toBeGreaterThan(ocean.height[mid]!);
  const ridge = new Uint16Array(ocean.height.length).fill(sea + 100);
  ridge[mid] = sea + 12000;
  const east = weather(ridge, p, { ...C.defaultClimate, wind: 'Eastward' });
  const west = weather(ridge, p, { ...C.defaultClimate, wind: 'Westward' });
  expect(east.rain[mid - 1]!).toBeGreaterThan(east.rain[mid + 1]!);
  expect(west.rain[mid - 1]!).toBeLessThan(west.rain[mid + 1]!);
  expect(west.temp[mid]!).toBeLessThan(west.temp[mid - 1]!);
});

it('promotes both kinds of water to linked map features', () => {
  const index = new Y.Doc();
  C.initWorld(index, { name: 'Valley' });
  const { doc, entry } = C.createEntity(index, C.ensureMapType(index).id, 'Coast');
  for (const [type, start] of [
    ['LineString', t.flow.findIndex((_, i) => river(t, i))],
    ['Polygon', t.lake.indexOf(1)],
  ] as const) {
    doc.getMap('map').set('shape:' + C.newId(), {
      type, coordinates: trace(t, 512, start), color: '#31759a', entityId: type,
    });
  }
  expect(C.checkEntityDoc(doc, entry.id)).toEqual([]);
  expect(C.extractLinks(index, doc).sort()).toEqual(['LineString', 'Polygon']);
});
