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
