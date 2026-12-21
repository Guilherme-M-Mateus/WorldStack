import { it, expect } from 'vitest';
import * as Y from 'yjs';
import * as C from '../src/index.js';

const hash = 'c'.repeat(64);
const params: C.TerrainParams = { version: 2, seed: 1234, cells: 10000, template: 'Continents', sea: 50, north: 70, south: -50 };
const base = { ...params, kind: 'terrain', hash };
function mapDoc() {
  const index = new Y.Doc();
  C.initWorld(index, { name: 'Valley' });
  const { doc, entry } = C.createEntity(index, C.ensureMapType(index).id, 'Coast');
  return { index, doc, entry };
}

it('validates terrain v2 bases, edits and climate', () => {
  expect(C.isMapBase(base)).toBe(true);
  expect(C.isMapBase({ ...base, cells: 12345 })).toBe(false);
  expect(C.isMapBase({ ...base, south: 65 })).toBe(false);
  expect(C.isEdit({ tool: 'Raise', cells: [1, 2] })).toBe(true);
  expect(C.isEdit({ tool: 'Biome', cells: [1], biome: 3 })).toBe(true);
  expect(C.isEdit({ tool: 'Biome', cells: [1] })).toBe(false);
  expect(C.isEdit({ tool: 'Raise', cells: [] })).toBe(false);
  expect(C.isEdit({ tool: 'Raise', cells: [40000] })).toBe(false);
  expect(C.isClimate({ temperature: 2, humidity: -10 })).toBe(true);
  expect(C.isClimate({ temperature: 2, humidity: -10, wind: 'Eastward' })).toBe(false);
});

it('keeps old v1 terrain documents editable but no longer shows them as a map base', () => {
  const { doc, entry } = mapDoc();
  const v1 = { kind: 'terrain', version: 1, seed: 1, width: 512, template: 'Continent', roughness: 50, sea: 50, erosion: false, north: 75, south: -65, hash };
  doc.transact(() => {
    doc.getMap('map').set('base', v1);
    doc.getMap('map').set('climate', { temperature: 0, humidity: 0, wind: 'Eastward' });
    doc.getMap('map').set('checkpoint', { hash, count: 2, digest: hash });
    doc.getArray('strokes').push([{ tool: 'Raise', radius: 7, biome: 2, points: [65000] }]);
  });
  expect(C.checkEntityDoc(doc, entry.id)).toEqual([]);
  expect(C.isMapBase(v1)).toBe(false);
  expect(C.isLegacyTerrain(v1)).toBe(true);
  // Once a v2 world replaces it, only v2 edits are accepted.
  doc.getMap('map').set('base', base);
  expect(C.checkEntityDoc(doc, entry.id)).toContain('Invalid terrain strokes');
  doc.getArray('strokes').delete(0, 1);
  doc.getArray('strokes').push([{ tool: 'Lower', cells: [5, 6] }]);
  expect(C.checkEntityDoc(doc, entry.id).filter((p) => p.includes('strokes'))).toEqual([]);
});

it('stores time-aware claims as map features and mirrors them', () => {
  const { index, doc, entry } = mapDoc();
  const faction = C.createEntity(index, C.ensureMapType(index).id, 'Varn').entry;
  const claim: C.MapClaim = { type: 'Claim', entityId: faction.id, cells: [3, 4, 5], color: '#9b3d2e', from: { day: 10, precision: 'year', circa: false } };
  expect(C.isMapClaim(claim)).toBe(true);
  expect(C.isMapClaim({ ...claim, cells: [-1] })).toBe(false);
  expect(C.isMapClaim({ ...claim, color: 'red' })).toBe(false);
  const key = 'claim:' + C.newId();
  doc.transact(() => {
    doc.getMap('map').set('base', base);
    doc.getMap('map').set(key, claim);
  });
  expect(C.checkEntityDoc(doc, entry.id)).toEqual([]);
  expect(C.mapFeatures(doc).get(key)).toEqual(claim);
  const ctx = C.mirrorContext(index);
  const written = C.parseMapSidecar(C.mapSidecar(ctx, doc));
  expect(written.shapes?.[key]).toEqual(claim);
  // Deleting the claim from the file deletes it from the map.
  expect(C.applyMapSidecar(ctx, doc, written, { ...written, shapes: {} })).toEqual([]);
  expect(doc.getMap('map').has(key)).toBe(false);
});

it('mirrors terrain edits without erasing concurrent ones', () => {
  const { index, doc } = mapDoc();
  const ctx = C.mirrorContext(index),
    op: C.Edit = { tool: 'Raise', cells: [10, 11] };
  const plane = C.planePresets[1]!.plane;
  const file = { base, climate: C.defaultClimate, plane, strokes: [op], pins: [] };
  expect(C.applyMapSidecar(ctx, doc, undefined, file)).toEqual([]);
  const written = C.parseMapSidecar(C.mapSidecar(ctx, doc));
  expect(written.strokes).toEqual([op]);
  expect(written.climate).toEqual(C.defaultClimate);
  expect(written.plane).toEqual(plane);
  expect(C.checkEntityDoc(doc, C.entityMeta(doc).id)).toEqual([]);
  expect(C.applyMapSidecar(ctx, doc, written, { ...written, plane: { ...plane, seaColor: 'red' } })).toContain('Invalid terrain plane');
  doc.getArray('strokes').push([{ ...op, tool: 'Lower' }]);
  expect(C.applyMapSidecar(ctx, doc, written, { ...file, strokes: [] })).toContain('Terrain changed while editing the map file');
  expect(doc.getArray('strokes').length).toBe(2);
});
