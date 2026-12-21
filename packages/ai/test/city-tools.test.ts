import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { H, W } from '@worldstack/core/geo';
import { terrainOf, terrainWorld } from '../src/terrain.js';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { applyChangeSet, previewChangeSet, worldTools, type ImagePort } from '../src/index.js';
import { changeSetWriter, listChangeSets, remainingOps } from '../src/changes/sets.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-city-'));
  const world = await WorldStore.create(dir, { name: 'Coast' }, nodePlatform);
  cleanup.push(async () => { await world.close(); await rm(dir, { recursive: true, force: true }); });
  const doc = await world.createEntity(C.ensureMapType(world.index).id, 'Realm');
  const map = C.entityMeta(doc).id;
  doc.getMap('map').set('base', { kind: 'image', hash: 'a'.repeat(64) });
  const tools = () => worldTools({ world, visible: () => true, audience: { role: 'owner' }, images: {} as ImagePort,
    propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
  const run = async (name: string, input: unknown) => {
    const result = await tools().find(t => t.name === name)!.run(input);
    if (typeof result !== 'string') throw new Error('Expected text');
    return result;
  };
  const propose = (input: unknown) => run('propose_city', input);
  const latest = async () => (await listChangeSets(world)).at(-1)!;
  const apply = async () => {
    const set = await latest();
    const results = await applyChangeSet(world, set, set.ops.map(o => o.id), () => true);
    expect(results.map(r => r.status)).toEqual(set.ops.map(() => 'applied'));
    return results;
  };
  async function city() {
    const doc = await world.createEntity(C.MAP_TYPE, 'Testford');
    const data = doc.getMap('map');
    const map = C.entityMeta(doc).id;
    const params = C.defaultParams(3000), site = C.defaultSite(), base: C.CityBase = { kind: 'city', version: 1, seed: 7 };
    data.set('base', base);
    data.set('city', params);
    data.set('site', site);
    return { doc, data, map, params, site, base };
  }
  return { world, doc, map, run, propose, latest, apply, city };
}

it('reads a generated city, its plan and visible notables', async () => {
  const { world, run, city } = await setup();
  const { map, doc, params, site, base } = await city();
  doc.getMap('map').set('pin:' + C.newId(), { type: 'Point', entityId: map, coordinates: [0.2, 0.3] });
  doc.getArray('strokes').push([
    { op: 'add', kind: 'tavern', polygon: [[50, 50], [70, 50], [70, 70], [50, 70]] },
    { op: 'building', at: [60, 60], name: 'The Lantern' },
  ]);
  const read = JSON.parse(await run('read_city', { map }));
  const generated = C.generateCity(base.seed, params, site, doc.getArray<C.CityEdit>('strokes').toArray());
  expect(read).toMatchObject({ name: 'Testford', seed: 7, params: { population: 3000 }, overrides: {}, site,
    editCount: 2, skippedCount: generated.stats.skipped, plan: { tier: generated.plan.tier, counts: expect.any(Object) },
    notables: { pins: [{ name: 'Testford', x: 0.2, y: 0.3 }], buildings: expect.any(Array) }, wards: expect.any(Object) });
  expect(read.params).not.toHaveProperty('overrides');
  expect(Object.values(read.plan.counts).every(n => Number(n) > 0)).toBe(true);
  expect(read.notables.buildings).toContainEqual({ name: 'The Lantern', kind: expect.any(String), at: [expect.any(Number), expect.any(Number)] });
  expect(JSON.parse(await run('read_map', { map }))).toMatchObject({ city: true, width: generated.size, height: generated.size, units: 'metres' });
  expect(JSON.parse(await run('inspect_map', { map, x: 0.5, y: 0.5 }))).toMatchObject({ city: true });
  await expect(run('view_map', { map })).rejects.toThrow('Use read_city');
  const players = worldTools({ world, visible: () => true });
  expect(players.some(t => t.name === 'propose_city')).toBe(false);
});

it('proposes entities, links, city data and a world pin for GM review', async () => {
  const { world, doc, map, propose, latest, apply, run } = await setup();
  const location = C.addType(world.index, { name: 'Location', icon: 'map', color: '#000000', fields: [
    { label: 'Population', kind: 'number' }, { label: 'Maps', kind: 'link', options: { many: true, allowedTypes: [C.MAP_TYPE] } },
  ] });
  await propose({ create: { world_map: map, x: 0.25, y: 0.7, name: 'Testford', params: { population: 4200 },
    overrides: { counts: { tavern: 6 } }, site: { relief: 1 } } });
  const set = await latest();
  expect(set.ops.map(o => o.kind)).toEqual(['entity', 'entity', 'fields', 'map', 'pins']);
  expect(C.mapPins(doc)).toEqual([]);
  const preview = await previewChangeSet(world, set);
  expect(preview.flatMap(p => p.problems)).toEqual([]);
  expect(preview[3]?.diff).toContainEqual({ op: '+', text: expect.stringMatching(/^city Testford \(.+, 4,200 people/) });
  const [place, city] = await apply();
  const stored = await world.entity(city!.message);
  const data = stored.getMap('map');
  expect(C.isCityBase(data.get('base'))).toBe(true);
  expect(C.isCityParams(data.get('city'))).toBe(true);
  expect(data.get('city')).toMatchObject({ population: 4200, overrides: { counts: { tavern: 6 } } });
  expect(data.get('site')).toEqual({ ...C.defaultSite(), relief: 1 });
  expect(C.isMapSettings(data.get('settings'))).toBe(true);
  expect(C.checkEntityDoc(stored, city!.message)).toEqual([]);
  expect(C.mapPins(doc)[0]?.[1]).toMatchObject({ entityId: city!.message, coordinates: [0.25, 0.7] });
  const fields = C.getFieldValues(await world.entity(place!.message));
  expect(fields[location.fields[0]!.id]).toBe(4200);
  expect(fields[location.fields[1]!.id]).toEqual([city!.message]);
  expect(JSON.parse(await run('read_city', { map: city!.message })).name).toBe('Testford');
});

it('reads the roads that meet at the world pin into the city site', async () => {
  const { doc, map, propose, latest, apply, world } = await setup();
  // A road through the pin (west to east) and one ending at it from the south.
  doc.getMap('map').set('shape:' + C.newId(), { type: 'LineString', coordinates: [[0.2, 0.5], [0.8, 0.5]], color: '#7a5230' });
  doc.getMap('map').set('shape:' + C.newId(), { type: 'LineString', coordinates: [[0.5, 0.9], [0.5, 0.505]], color: '#7a5230' });
  await propose({ create: { world_map: map, x: 0.5, y: 0.5, name: 'Crossway' } });
  expect((await latest()).ops.map(o => o.kind)).toContain('map');
  const results = await apply();
  const maps = (await Promise.all(results.map(r => world.entity(r.message).catch(() => undefined))))
    .filter(d => d && C.isCityBase(d.getMap('map').get('base')));
  const roads = (maps[0]!.getMap('map').get('site') as C.Site).roads!;
  expect(roads).toHaveLength(3);
  const bearings = roads.map(r => Math.round(((r.angle * 180 / Math.PI) + 360) % 360)).sort((a, b) => a - b);
  expect(bearings).toEqual([0, 90, 180]);
});

it('samples a terrain site at the world pin and applies site overrides', async () => {
  const { world, doc, map, run, propose, apply } = await setup();
  doc.getMap('map').delete('base');
  await run('propose_terrain', { map, generate: { template: 'Continents', seed: 7, cells: 10000 } });
  await apply();
  const terrain = await terrainWorld(terrainOf(doc)!, hash => world.readAsset(hash));
  const x = 0.4, y = 0.6;
  await propose({ create: { world_map: map, x, y, name: 'Testford', site: { fertility: 9 } } });
  const [result] = await apply();
  const site = (await world.entity(result!.message)).getMap('map').get('site');
  expect(site).toEqual({ ...C.siteAt(terrain, x * W, y * H), fertility: 9 });
}, 30_000);

it('keeps reference dependencies usable after partial review', async () => {
  const { world, map, propose, latest } = await setup();
  C.addType(world.index, { name: 'Location', icon: 'map', color: '#000000', fields: [{ label: 'Maps', kind: 'link' }] });
  await propose({ create: { world_map: map, x: 0.5, y: 0.5, name: 'Testford' } });
  const set = await latest();
  const results = await applyChangeSet(world, set, set.ops.slice(1, 4).map(op => op.id), () => true);
  expect(results.map(r => r.status)).toEqual(['skipped', 'applied', 'skipped', 'applied', 'skipped']);
  const remaining = { ...set, ops: remainingOps(set, results) };
  expect((await previewChangeSet(world, remaining)).flatMap(p => p.problems)).toEqual([]);
  expect((await applyChangeSet(world, remaining, remaining.ops.map(o => o.id), () => true)).map(r => r.status))
    .toEqual(['applied', 'applied', 'applied']);
});

it('merges basic params, overrides and site, and removes null overrides', async () => {
  const { world, city, propose, latest, apply } = await setup();
  const { map, data, site } = await city();
  await propose({ map, params: { population: 5000, economy: { trade: 8 } },
    overrides: { counts: { tavern: 6, inn: 3 }, layout: 'grid' }, site: { relief: 2 } });
  const [preview] = await previewChangeSet(world, await latest());
  expect(preview?.diff.map(d => d.text)).toEqual(expect.arrayContaining(['~ city population 3000 → 5000', '~ city override counts.tavern 6']));
  await apply();
  await propose({ map, params: { economy: { fishing: 7 } }, overrides: { counts: { tavern: null }, layout: null } });
  await apply();
  expect(data.get('city')).toEqual({ ...C.defaultParams(5000), economy: { ...C.defaultParams().economy, trade: 8, fishing: 7 },
    overrides: { counts: { inn: 3 } } });
  expect(data.get('site')).toEqual({ ...site, relief: 2 });
});

it('converts city edit fractions and building names, then regenerates with the same edits', async () => {
  const { world, city, propose, latest, apply } = await setup();
  const { map, doc, data, base, params, site } = await city();
  const { size } = C.generateCity(base.seed, params, site);
  await propose({ map, edits: [{ op: 'building', kind: 'tAvErN', at: [0.25, 0.75] }, { op: 'ward', kind: 'Market', at: [0.5, 0.5] }] });
  const [preview] = await previewChangeSet(world, await latest());
  expect(preview?.diff.map(d => d.text)).toContain('~ city edit ward → market');
  await apply();
  const strokes = doc.getArray('strokes');
  const edits = strokes.toArray();
  expect(edits).toEqual([{ op: 'building', kind: 'tavern', at: [size / 4, size * 0.75] },
    { op: 'ward', kind: 'market', at: [size / 2, size / 2] }]);
  await propose({ map, regenerate: { seed: 123 } });
  await apply();
  expect(data.toJSON()).toEqual({ base: { ...base, seed: 123 }, city: params, site });
  expect(strokes.toArray()).toEqual(edits);
  expect(C.checkEntityDoc(doc, map)).toEqual([]);
});

it('rejects invalid city requests and reports base conflicts during review', async () => {
  const { world, map, city, propose } = await setup();
  const current = await city();
  await expect(propose({ map, edits: [{ op: 'wall', points: 'none' }] })).rejects.toThrow('need a generated city map');
  await expect(propose({ map: current.map, params: { population: -1 } })).rejects.toThrow('Invalid city params');
  await expect(propose({ map: current.map, overrides: { typo: null } })).rejects.toThrow('Unknown city override');
  await expect(propose({ map: current.map, edits: [{ op: 'ward', at: [1.1, 0.5], kind: 'market' }] })).rejects.toThrow(/edits 1: .*fractions/);
  await expect(propose({ map: current.map, edits: [{ op: 'building', at: [0.5, 0.5], kind: 'imaginary' }] })).rejects.toThrow(/edits 1: Invalid building edit/);
  await expect(propose({ map: current.map, regenerate: { seed: -1 } })).rejects.toThrow('regenerate.seed');
  await expect(propose({ map: current.map, site: { biome: 'imaginary' } })).rejects.toThrow('Invalid city site');
  const [preview] = await previewChangeSet(world, { id: 'test', author: 'chat', created: 0, note: '', ops: [
    { id: 'map', kind: 'map', mapId: map, cityBase: current.base, city: current.params, site: current.site },
  ] });
  expect(preview?.problems).toContain('City creation needs a map with no base or strokes');
  expect(await listChangeSets(world)).toEqual([]);
});
