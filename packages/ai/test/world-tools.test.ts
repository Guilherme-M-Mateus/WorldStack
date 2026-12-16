// packages/ai/test/world-tools.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { changeSetWriter, listChangeSets } from '../src/changes/sets.js';
import { worldTools } from '../src/world-tools.js';

function textResult(result: unknown) {
  if (typeof result !== 'string') throw new Error('Expected a text result');
  return result;
}

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

it('reads only visible entities and proposes instead of writing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(world.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Title', kind: 'text' }, { label: 'Secret', kind: 'text', gmOnly: true }] });
  const velk = C.entityMeta(await world.createEntity(person.id, 'Velk')).id;
  const hidden = C.entityMeta(await world.createEntity(person.id, 'Hidden')).id;
  await world.flush();
  const writer = changeSetWriter(world, 'chat');
  const tools = worldTools({
    world,
    visible: (e) => e.id !== hidden,
    propose: { author: 'chat', writer },
  });
  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input).then(textResult);

  expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks', 'list_maps', 'read_map', 'list_trash',
    'propose_edit', 'propose_entity', 'propose_type', 'propose_fields', 'propose_page', 'propose_rename', 'propose_trash', 'propose_restore', 'propose_type_change', 'propose_pins']);
  expect(JSON.parse(await run('list_entities', {}))).toEqual([{ id: velk, name: 'Velk', type: 'Character' }]);
  expect(JSON.parse(await run('list_types', {}))[0].fields).toEqual([{ label: 'Title', kind: 'text' }]);
  expect(await run('read_entity', { id: velk })).toContain('name: Velk');
  await expect(run('read_entity', { id: hidden })).rejects.toThrow('no entity');
  await expect(run('read_entity', {})).rejects.toThrow('id must be');
  expect(JSON.parse(await run('search', { query: 'Velk' })).map((h: { id: string }) => h.id)).toEqual([velk]);

  const file = await run('read_entity', { id: velk });
  expect(await run('propose_edit', { entityId: velk, markdown: file.replace('---\n', '---\nTitle: Baron\n'), note: 'Give him a title' })).toMatch(/^Proposed/);
  await expect(run('propose_edit', { entityId: velk, markdown: file.replace('---\n', '---\nrank: 2\n') })).rejects.toThrow('rank: no such field');
  await run('propose_entity', { type: 'character', markdown: '---\nname: Mira\n---\nA smuggler.' });
  await run('propose_type', { name: 'Ship', fields: [{ label: 'Crew', kind: 'number' }] });
  expect((await listChangeSets(world))[0]!.ops.map((p) => p.kind)).toEqual(['edit', 'entity', 'type']);
  expect(C.listEntries(world.index)).toHaveLength(2);

  expect(worldTools({ world, visible: () => true }).map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'backlinks', 'list_maps', 'read_map']);
  await world.close();
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(world.index, { name: 'Person', icon: 'user', color: '#000000', fields: [
    { label: 'Age', kind: 'number' }, { label: 'Rank', kind: 'select', options: { choices: ['A'] } }, { label: 'Friend', kind: 'link' },
  ] });
  const entity = C.entityMeta(await world.createEntity(person.id, 'Velk')).id;
  const hidden = C.entityMeta(await world.createEntity(person.id, 'Hidden')).id;
  const gone = C.entityMeta(await world.createEntity(person.id, 'Gone')).id;
  await world.trashEntity(gone);
  const tools = worldTools({ world, visible: e => e.id !== hidden, propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
  const run = (name: string, input: unknown) => tools.find(t => t.name === name)!.run(input).then(textResult);
  return { world, person, entity, hidden, gone, run };
}

it('reads trash and visible backlinks from fields and pages', async () => {
  const { world, person, entity, hidden, gone, run } = await setup();
  const linked = await world.createEntity(person.id, 'Linked');
  const mention = await world.createEntity(person.id, 'Mention');
  C.setField(world.index, linked, person.fields[2]!.id, [entity]);
  for (const doc of [mention, await world.entity(hidden)])
    C.entityBody(doc).insert(0, C.markdownToBody('[[Velk]]', C.mirrorContext(world.index)));
  expect(JSON.parse(await run('list_trash', {}))).toEqual([{ id: gone, name: 'Gone', type: 'Person', deletedAt: expect.any(Number) }]);
  expect(JSON.parse(await run('backlinks', { entity }))).toEqual([
    { id: C.entityMeta(linked).id, name: 'Linked' }, { id: C.entityMeta(mention).id, name: 'Mention' },
  ]);
  await expect(run('backlinks', { entity: hidden })).rejects.toThrow('no entity');
  await world.close();
});

it('groups every new tool, resolves draft refs, and keeps changes out of the world', async () => {
  const { world, person, entity, gone, run } = await setup();
  expect(await run('propose_entity', { type: 'Person', markdown: '---\nname: Mira\n---' })).toContain('ref:e1');
  const ref = 'ref:e1';
  await run('propose_fields', { items: [{ entity: ref, set: { Age: '24', exists: { from: '=1/day' } } }, { entity, set: { Age: null } }], note: 'ages' });
  await run('propose_page', { items: [{ entity, mode: 'append', markdown: '[[Mira]]' }] });
  expect(JSON.parse(await run('backlinks', { entity: ref }))).toEqual([{ id: entity, name: 'Velk' }]);
  expect(JSON.parse(await run('timeline', { entityId: ref }))[0]).toMatchObject({ id: ref, from: '=1/day' });
  const file = await run('read_entity', { id: ref });
  expect(file).toContain('Age: 24');
  await run('propose_edit', { entityId: ref, markdown: file + '\nNew line.' });
  await run('propose_rename', { items: [{ entity: ref, name: 'Lady Mira' }] });
  await run('propose_trash', { items: [{ entity }] });
  await run('propose_restore', { items: [{ entity: gone }] });
  await run('propose_type_change', { items: [{ type: person.id, remove: ['Age'], add: [{ label: 'Years', kind: 'number' }],
    choices: [{ field: 'Rank', choices: ['B'] }] }] });
  const sets = await listChangeSets(world);
  expect(sets).toHaveLength(1);
  expect(sets[0]!.ops.map(o => o.kind)).toEqual(['entity', 'fields', 'fields', 'page', 'edit', 'rename', 'trash', 'restore', 'type_change']);
  expect(sets[0]!.ops.at(-1)).toMatchObject({ remove: [person.fields[0]!.id], choices: [{ fieldId: person.fields[1]!.id, choices: ['B'] }] });
  expect(C.listEntries(world.index).map(e => e.name)).toEqual(['Velk', 'Hidden']);
  expect(C.getType(world.index, person.id)).toEqual(person);
  await world.close();
});

it('collects errors across items and never saves part of an invalid call', async () => {
  const { world, entity, hidden, gone, run } = await setup();
  const batch = (name: string, ...items: unknown[]) => run('propose_' + name, { items });
  await expect(batch('fields', { entity, set: { Age: 4 } }, { entity, set: { Age: 'old' } }, { entity, set: { Unknown: null } }))
    .rejects.toThrow(/Item 2.*Age.*Item 3.*Unknown/);
  await expect(batch('page', { entity, mode: 'insert', markdown: 'text' })).rejects.toThrow('mode');
  await expect(batch('rename', { entity, name: ' ' })).rejects.toThrow('name');
  await expect(batch('trash', { entity }, { entity: hidden })).rejects.toThrow('no entity');
  await expect(batch('restore', { entity: gone }, { entity })).rejects.toThrow('not in the trash');
  await expect(batch('type_change', { type: 'Person', remove: ['Missing'] })).rejects.toThrow('Missing');
  await expect(batch('type_change', { type: 'Person', choices: [{ field: 'Age', choices: ['x'] }] })).rejects.toThrow('does not apply');
  await expect(batch('type_change', { type: 'Person', add: [{ label: 'Bad', kind: 'select' }] })).rejects.toThrow('choice');
  await expect(batch('trash', { entity: 'ref:e1' })).rejects.toThrow('Unknown reference');
  await expect(batch('trash')).rejects.toThrow('at least one');
  await expect(batch('fields', { entity, set: {} })).rejects.toThrow('Invalid');
  await expect(run('propose_trash', { items: [{ entity }], note: 'x'.repeat(2001) })).rejects.toThrow('too long');
  await expect(run('propose_entity', { type: 'Person', markdown: 'no name' })).rejects.toThrow('name');
  await expect(run('propose_type', { name: 'Ship', fields: [{ label: 'Bad', kind: 'other' }] })).rejects.toThrow('Invalid');
  expect(await listChangeSets(world)).toEqual([]);
  await world.close();
});

it('keeps draft ids out of backlinks and type changes', async () => {
  const { world, run, entity } = await setup();
  await run('propose_entity', { type: 'Person', markdown: '---\nname: Mira\n---' });
  await run('propose_entity', { type: 'Person', markdown: '---\nname: Baron\n---\n[[Mira]]' });
  expect(JSON.parse(await run('backlinks', { entity: 'ref:e1' }))).toEqual([{ id: 'ref:e2', name: 'Baron' }]);
  await run('propose_type_change', { items: [{ type: 'Person', add: [{ label: 'New', kind: 'text' }] }] });
  await expect(run('propose_type_change', { items: [{ type: 'Person', remove: ['New'] }] })).rejects.toThrow('still proposed');
  await expect(run('propose_edit', { entityId: entity, markdown: '---\nname: null\n---' })).rejects.toThrow('valid name');
  await expect(run('propose_fields', { items: [{ entity, set: { Friend: '[[Missing]]' } }] })).rejects.toThrow('no entity named');
  expect((await listChangeSets(world))[0]!.ops).toHaveLength(3);
  await world.close();
});

it('treats entities created earlier in the same change set as visible', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  C.addType(world.index, { name: 'Character', icon: 'user', color: '#000000', fields: [] });
  // Like the UI: only entities that existed when the tools were built pass the filter.
  const known = new Set(C.listEntries(world.index).map((e) => e.id));
  const tools = worldTools({ world, visible: (e) => known.has(e.id), propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input).then(textResult);
  expect(await run('propose_entity', { type: 'Character', markdown: '---\nname: Saltmere Warden\n---\n' })).toContain('ref:e1');
  await run('propose_rename', { items: [{ entity: 'ref:e1', name: 'Saltmere Keeper' }] });
  expect(await run('read_entity', { id: 'ref:e1' })).toContain('name: Saltmere Keeper');
  expect((await listChangeSets(world))[0]!.ops.map((op) => op.kind)).toEqual(['entity', 'rename']);
  await world.close();
});

it('lists visible maps, filters pins, rounds fractions and tolerates missing or unreadable images', async () => {
  const { world, entity, hidden, gone, run } = await setup();
  const doc = await world.createEntity(C.ensureMapType(world.index).id, 'Coast');
  const id = C.entityMeta(doc).id;
  const map = doc.getMap('map');
  const pin = C.newId();
  for (const entityId of [entity, hidden, gone])
    map.set('pin:' + (entityId === entity ? pin : C.newId()), { type: 'Point', entityId, coordinates: [0.12349, 0.56789] });
  const read = async () => JSON.parse(await run('read_map', { map: id }));
  expect(JSON.parse(await run('list_maps', {}))).toEqual([{ id, name: 'Coast', pins: 1, hasImage: false }]);
  expect(await read()).toEqual({ id, name: 'Coast', width: null, height: null, pins: [{ pin, entityId: entity, name: 'Velk', x: 0.123, y: 0.568 }] });
  for (const hash of ['f'.repeat(64), await world.putAsset(Uint8Array.of(1, 2), 'gif')]) {
    map.set('base', { kind: 'image', hash });
    expect(await read()).toMatchObject({ width: null, height: null });
  }
  const hash = await world.putAsset(Uint8Array.of(71, 73, 70, 56, 57, 97, 3, 0, 4, 0), 'gif');
  map.set('base', { kind: 'image', hash });
  expect(await read()).toMatchObject({ width: 3, height: 4 });
  expect(JSON.parse(await run('list_maps', {}))[0].hasImage).toBe(true);
  await expect(run('read_map', { map: entity })).rejects.toThrow('Expected a map');
  await expect(run('read_map', {})).rejects.toThrow('map must be');
  const restricted = worldTools({ world, visible: e => e.id !== id, propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
  const call = (name: string) => restricted.find(t => t.name === name)!.run({ map: id });
  expect(await call('list_maps')).toBe('[]');
  for (const name of ['read_map', 'propose_pins']) await expect(call(name)).rejects.toThrow('no entity');
  await world.close();
});

it('proposes one complete pin op, reports item errors and catches duplicates across calls', async () => {
  const { world, entity, hidden, run } = await setup();
  const doc = await world.createEntity(C.ensureMapType(world.index).id, 'Coast');
  const map = C.entityMeta(doc).id;
  const pin = C.newId();
  doc.getMap('map').set('pin:' + pin, { type: 'Point', entityId: entity, coordinates: [0, 1] });
  const propose = (args: object) => run('propose_pins', { map, ...args });
  const point = { entity, x: 0.2, y: 0.4 };
  await expect(propose({})).rejects.toThrow('Invalid');
  await expect(propose({ map: entity, remove: [pin] })).rejects.toThrow('Expected a map');
  await expect(propose({ add: Array(201).fill(point) })).rejects.toThrow('200');
  await expect(propose({ add: [{ ...point, entity: hidden }, { ...point, x: -1 }, { ...point, entity: 'ref:e1' }],
    move: [{ pin, x: Infinity, y: 0 }], remove: [null, 'missing'] })).rejects.toThrow(/add 1.*no entity.*add 2.*between.*add 3.*Unknown reference.*move 1.*remove 1.*remove 2.*Unknown pin/);
  await expect(propose({ remove: [pin], add: [point, point] })).rejects.toThrow('add 2: Entity already pinned');
  expect(await listChangeSets(world)).toEqual([]);
  await run('propose_entity', { type: 'Person', markdown: '---\nname: Mira\n---' });
  const ref = { ...point, entity: 'ref:e1' };
  expect(await propose({ add: [ref], move: [{ pin, x: 1, y: 0 }], note: 'Mark Mira' })).toContain('Proposed');
  await expect(propose({ add: [ref] })).rejects.toThrow('already pinned');
  await propose({ remove: [pin], add: [point] });
  const [set] = await listChangeSets(world);
  expect(set?.note).toBe('Mark Mira');
  expect(set?.ops).toMatchObject([{ kind: 'entity' }, { kind: 'pins', mapId: map, add: [{ ...ref, pin: expect.stringMatching(/^[a-f0-9-]{36}$/) }],
    move: [{ pin, x: 1, y: 0 }] }, { remove: [pin], add: [point] }]);
  expect(C.mapPins(doc)).toEqual([['pin:' + pin, { type: 'Point', entityId: entity, coordinates: [0, 1] }]]);
  await world.close();
});
