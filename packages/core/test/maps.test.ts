import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { checkEntityDoc, createEntity, ensureMapType, extractLinks, imageHashes, initWorld, newId } from '../src/index.js';

it('merges independent public pins and exposes only the map image as an asset', () => {
  const index = new Y.Doc();
  initWorld(index, { name: 'Marches' });
  index.getMap('meta').set('schemaVersion', 1);
  const type = ensureMapType(index);
  expect(index.getMap('meta').get('schemaVersion')).toBe(2);
  expect(ensureMapType(index)).toEqual(type);
  const { entry, doc } = createEntity(index, type.id, 'Atlas');
  const hash = 'a'.repeat(64);
  doc.getMap('map').set('base', { kind: 'image', hash });
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  for (const [d, entityId] of [[doc, 'north'], [peer, 'south']] as const)
    d.getMap('map').set('pin:' + newId(), { type: 'Point', coordinates: [0, 1], entityId });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
  expect(checkEntityDoc(doc, entry.id)).toEqual([]);
  expect(extractLinks(index, doc).sort()).toEqual(['north', 'south']);
  expect(imageHashes(doc, type)).toEqual(new Set([hash]));
  expect(imageHashes(doc, undefined).size).toBe(0);
  for (const value of [{ kind: 'image', hash: '../file' }, { kind: 'image', hash, secret: true }]) {
    doc.getMap('map').set('base', value);
    expect(checkEntityDoc(doc, entry.id)).toContain('Invalid public map feature');
  }
  doc.getMap('map').delete('base');
  doc.getMap('map').set('pin:' + newId(), { type: 'Point', coordinates: [NaN, 2], entityId: 'west' });
  expect(checkEntityDoc(doc, entry.id)).toContain('Invalid public map feature');
});

it('validates pin ranges and splits a pin when it moves', async () => {
  const { movePinAt, mapPins, isMapPin, resolver, inRange } = await import('../src/index.js');
  const pt = { type: 'Point', coordinates: [0.5, 0.5], entityId: 'cullet' };
  expect(isMapPin({ ...pt, from: { day: 3, precision: 'day', circa: false }, to: { event: 'e', edge: 'end' } })).toBe(true);
  expect(isMapPin({ ...pt, from: 3 })).toBe(false);
  expect(isMapPin({ ...pt, when: 3 })).toBe(false);
  const index = new Y.Doc();
  initWorld(index, { name: 'Marches' });
  const { doc } = createEntity(index, ensureMapType(index).id, 'Atlas');
  const key = 'pin:' + newId();
  doc.getMap('map').set(key, pt);
  movePinAt(index, doc, key, [0.1, 0.2], { day: 10, precision: 'day', circa: false });
  const pins = mapPins(doc).map(([, p]) => p);
  expect(pins).toHaveLength(2);
  const at = (day: number) => pins.filter((p) => inRange(p, day, resolver(index))).map((p) => p.coordinates);
  expect(at(9)).toEqual([[0.5, 0.5]]);
  expect(at(10)).toEqual([[0.1, 0.2]]);
});

it('validates map layers and keeps private features and lifted fog scoped to the recipient and map', async () => {
  const C = await import('../src/index.js');
  const index = new Y.Doc();
  initWorld(index, { name: 'Marches' });
  const { entry, doc } = createEntity(index, ensureMapType(index).id, 'Coast');
  const gm = new Y.Doc(), known = new Y.Doc();
  const key = 'shape:' + newId(), fog = 'shape:' + newId();
  const coordinates = [[0, 0], [1, 0], [1, 1]];
  const region = { type: 'Polygon', entityId: 'port', coordinates, color: '#123abc' };
  gm.getMap('map').set(key, region);
  doc.getMap('map').set(fog, { type: 'Fog', coordinates });
  expect(C.checkGmDoc(gm)).toEqual([]);
  expect(C.checkEntityDoc(doc, entry.id)).toEqual([]);
  expect(C.mapFeatures(doc, gm).size).toBe(2);
  expect(C.mapFeatures(doc).has(key)).toBe(false);
  known.getMap('maps').set(entry.id + '/' + key, region);
  known.getMap('maps').set(entry.id + '/' + fog, 'lifted');
  expect([...C.mapFeatures(doc, undefined, known)]).toEqual([[key, region]]);
  expect([...C.mapFeatures(doc, undefined, new Y.Doc()).keys()]).toEqual([fog]);
  expect(C.mapFeatures(createEntity(index, entry.typeId, 'Other').doc, undefined, known).size).toBe(0);
  expect(C.pathLength([[0, 0], [1, 1], [1, 0]], 300, 400, 10)).toBe(90);
  for (const bad of [{ ...region, coordinates: [[1, 2]] }, { ...region, secret: true },
    { ...region, color: 'red' }, { type: 'LineString', coordinates, speed: -1, color: '#123456' }]) {
    doc.getMap('map').set(key, bad);
    expect(checkEntityDoc(doc, entry.id)).toContain('Invalid public map feature');
  }
});

it('validates every tile level before exposing its asset hashes', async () => {
  const C = await import('../src/index.js');
  const index = new Y.Doc();
  initWorld(index, { name: 'Marches' });
  const type = ensureMapType(index);
  const { doc } = createEntity(index, type.id, 'Coast');
  const tiles = { width: 2049, height: 512, hashes: [5, 3, 2, 1].map(n => Array(n).fill(String(n).repeat(64))) };
  const base = { kind: 'image', hash: 'a'.repeat(64), tiles };
  doc.getMap('map').set('base', base);
  expect(imageHashes(doc, type)).toEqual(new Set([base.hash, ...tiles.hashes.flat()]));
  expect(C.isMapBase({ ...base, tiles: { ...tiles, width: Infinity } })).toBe(false);
  expect(C.isMapBase({ ...base, tiles: { ...tiles, hashes: [] } })).toBe(false);
});
