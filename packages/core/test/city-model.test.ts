import { expect, it } from 'vitest';
import * as Y from 'yjs';
import * as C from '../src/index.js';
import { buildGrid, derive, generateHeights } from '../src/geo/index.js';

const base = { kind: 'city', seed: 42, version: 1 };
const city = C.defaultParams(), site = C.defaultSite(), at = [50, 60];
const edit = { op: 'building', at, kind: 'inn', material: 'stone', storeys: 3, name: 'The Anchor' };

it('validates city bases and all parameter overrides', () => {
  expect(C.isMapBase(base)).toBe(true);
  for (const patch of [{ seed: -1 }, { version: 2 }, { extra: 1 }, { seed: NaN }])
    expect(C.isCityBase({ ...base, ...patch })).toBe(false);
  expect(C.isCityParams(city)).toBe(true);
  expect(C.isCityParams({ ...city, overrides: C.planCity(city, site) })).toBe(true);
  for (const patch of [{ population: 19 }, { population: 500001 }, { population: 20.5 }, { defense: 11 },
    { wealth: 0 }, { era: 'modern' }, { economy: {} }, { economy: { ...city.economy, crafts: -1 } },
    { overrides: { counts: { unknown: 1 } } }, { overrides: { counts: { inn: 10001 } } },
    { overrides: { counts: { inn: 1.1 } } }, { overrides: { layout: 'auto' } }, { overrides: { area: Infinity } },
    { overrides: { materials: { timber: .5 } } }, { overrides: { bad: 0 } }, { extra: 1 }])
    expect(C.isCityParams({ ...city, ...patch })).toBe(false);
});

it('rejects invalid sites and malformed edits', () => {
  expect(C.isSite(site)).toBe(true);
  for (const patch of [{ rain: -1 }, { biome: 'Mars' }, { slope: 36 }, { relief: 3 }, { downhill: NaN },
    { river: { angle: 0, width: 0, offset: 0 } }, { coast: { kind: 'sea', angle: 0, offset: 2 } }, { extra: 1 }])
    expect(C.isSite({ ...site, ...patch })).toBe(false);
  const polygon = [at, [40, 50], [70, 60]];
  for (const v of [edit, { op: 'add', polygon, kind: 'house' }, { op: 'remove', polygon }, { op: 'ward', at, kind: 'farm' },
    { op: 'road', points: polygon, width: 4 }, { op: 'wall', points: 'none' }, { op: 'tower', at }, { op: 'gate', at }, { op: 'remove feature', at }])
    expect(C.isCityEdit(v)).toBe(true);
  for (const patch of [{ kind: 'other' }, { op: 'constructor' }, { at: [Infinity, 0] }, { at: [-1, 2] }, { name: 'a'.repeat(81) },
    { storeys: 21 }, { material: 'gold' }, { extra: true }]) expect(C.isCityEdit({ ...edit, ...patch })).toBe(false);
  expect(C.isCityEdit({ op: 'remove', polygon: [at, at] })).toBe(false);
  expect(C.isCityEdit({ op: 'wall', points: Array(513).fill(at) })).toBe(false);
  expect(C.isCityEdit({ op: 'road', points: polygon, width: 41 })).toBe(false);
});

it('samples rivers and shores in a generated world', () => {
  const p: C.TerrainParams = { version: 2, seed: 4242, cells: 10000, template: 'Continents', sea: 50, north: 60, south: 10 };
  const g = buildGrid(p.seed, p.cells), w = derive(p, generateHeights(p), [], C.defaultClimate, g);
  function sample(i: number) {
    expect(i).toBeGreaterThanOrEqual(0);
    const s = C.siteAt(w, g.x[i]!, g.y[i]!);
    expect(C.isSite(s)).toBe(true);
    return s;
  }
  expect(sample(w.river.findIndex(id => id >= 0)).river?.offset).toBe(0);
  expect(sample(w.coast.findIndex(d => d === 1)).coast).toBeDefined();
});

it('round-trips city sidecars and rejects mismatched strokes', () => {
  const index = new Y.Doc();
  C.initWorld(index, { name: 'Realm' });
  C.ensureMapType(index);
  const { doc, entry } = C.createEntity(index, C.MAP_TYPE, 'Town');
  const ctx = C.mirrorContext(index);
  const file = C.parseMapSidecar(JSON.stringify({ base, city, site, strokes: [edit], pins: [] }));
  expect(C.applyMapSidecar(ctx, doc, undefined, file)).toEqual([]);
  expect(C.checkEntityDoc(doc, entry.id)).toEqual([]);
  expect(C.parseMapSidecar(C.mapSidecar(ctx, doc))).toEqual(file);
  const bad = { tool: 'Raise', cells: [0] };
  expect(C.applyMapSidecar(ctx, doc, file, { ...file, strokes: [bad] })).toContain('Invalid city strokes');
  expect(C.applyMapSidecar(ctx, doc, file, { ...file, city: {}, site: {} })).toHaveLength(2);
  doc.getArray('strokes').push([bad]);
  expect(C.checkEntityDoc(doc, entry.id)).toContain('Invalid city strokes');
});

it('checks stroke limits after verifying root types', () => {
  const malformed = new Y.Doc();
  malformed.getArray('map');
  malformed.getArray('strokes');
  expect(C.checkEntityDoc(malformed, 'id')).toContain('root "map" must be a map');
  const doc = new Y.Doc();
  doc.getMap('map').set('base', base);
  doc.getArray('strokes').push(Array(C.cityEditLimit + 1).fill(edit));
  expect(C.checkEntityDoc(doc, 'id')).toContain('Invalid city strokes');
});
