// packages/ai/test/changes.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { lineDiff } from '../src/diff.js';
import { applyOp, isOp, previewOp, type Op } from '../src/changes/ops.js';
import { applyChangeSet, changeSetWriter, dropChangeSet, isChangeSet, listChangeSets, previewChangeSet, remainingOps, saveChangeSet, setPinPosition } from '../src/changes/sets.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function world() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const w = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(w.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Title', kind: 'text' }] });
  const doc = await w.createEntity(person.id, 'Velk');
  const id = C.entityMeta(doc).id;
  const read = () => w.withEntity(id, (d) => C.entityToMarkdown(C.mirrorContext(w.index), d, true));
  return { w, person, id, read };
}
const meta = { id: 'set', created: 1, author: 'chat', note: '' };

it('diffs lines', () => {
  expect(lineDiff('a\nb\nc', 'a\nc\nd')).toEqual([
    { op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: ' ', text: 'c' }, { op: '+', text: 'd' },
  ]);
  expect(lineDiff('', 'x')).toEqual([{ op: '+', text: 'x' }]);
});

describe('changes', () => {
  it('previews an edit without changing the world, then applies it', async () => {
    const { w, id, read } = await world();
    const base = await read();
    const proposed = base.replace('name: Velk', 'name: Baron Velk').replace('---\n', '---\nTitle: Baron\n') + '\nRules the marsh.\n';
    const p: Op = { id: 'p1', kind: 'edit', entityId: id, base, proposed };
    expect(isOp(p)).toBe(true);
    const preview = await previewOp(w, { ...meta, ops: [] }, p);
    expect(preview).toMatchObject({ title: 'Edit Velk', stale: false, problems: [] });
    expect(preview.diff.filter((l) => l.op === '+').map((l) => l.text)).toEqual(
      expect.arrayContaining(['Title: Baron', 'name: Baron Velk', 'Rules the marsh.']),
    );
    expect(await read()).toBe(base);
    expect(C.getEntry(w.index, id)?.name).toBe('Velk');
    expect(await applyOp(w, p, new Map())).toEqual([]);
    expect(C.getEntry(w.index, id)?.name).toBe('Baron Velk');
    expect(await read()).toContain('Rules the marsh.');
    await w.close();
  });

  it('saves an accepted edit to an entity that is not open', async () => {
    const { w, id, read } = await world();
    const base = await read();
    await w.close();
    const again = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
    const p: Op = { id: 'p0', kind: 'edit', entityId: id, base, proposed: base + '\nKept.\n' };
    expect(await applyOp(again, p, new Map())).toEqual([]);
    await again.close();
    const last = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
    expect(await last.withEntity(id, (d) => C.entityToMarkdown(C.mirrorContext(last.index), d, true))).toContain('Kept.');
    await last.close();
  });

  it('marks stale edits and keeps changes made since', async () => {
    const { w, person, id, read } = await world();
    const base = await read();
    await w.withEntity(id, (d) => C.setField(w.index, d, person.fields[0]!.id, 'Lord'));
    const p: Op = { id: 'p2', kind: 'edit', entityId: id, base, proposed: base + '\nA new line.\n' };
    expect((await previewOp(w, { ...meta, ops: [] }, p)).stale).toBe(true);
    await applyOp(w, p, new Map());
    const now = await read();
    expect(now).toContain('Title: Lord');
    expect(now).toContain('A new line.');
    await w.close();
  });

  it('creates entities and types, reports problems, and stores proposals locally', async () => {
    const { w, person } = await world();
    const entity: Op = { id: 'p3', kind: 'entity', ref: 'e1', typeId: person.id, proposed: '---\nname: Mira\nTitle: Smuggler\n---\n\nKnows the tunnels.\n' };
    const bad: Op = { id: 'p4', kind: 'entity', ref: 'e1', typeId: person.id, proposed: '---\nname: Odo\nrank: 3\n---\n' };
    const type: Op = { id: 'p5', kind: 'type', def: { name: 'Ship', icon: 'book', color: '#123456', fields: [{ label: 'Crew', kind: 'number' }] } };
    expect((await previewOp(w, { ...meta, ops: [] }, bad)).problems).toEqual(['rank: no such field']);
    expect((await previewOp(w, { ...meta, ops: [] }, entity)).problems).toEqual([]);
    expect(C.listEntries(w.index).map((e) => e.name)).toEqual(['Velk']);
    await applyOp(w, entity, new Map());
    await applyOp(w, type, new Map());
    expect([...C.listEntries(w.index),...C.listEntries(await w.named('gm-index'))].map((e) => e.name).sort()).toEqual(['Mira', 'Velk']);
    expect(C.listTypes(w.index).map((t) => t.name)).toContain('Ship');
    await saveChangeSet(w, { ...meta, id: 'p5', ops: [type] });
    await w.putLocal('proposal', 'junk', { kind: 'nope' });
    expect((await listChangeSets(w)).map((p) => p.id)).toEqual(['p5']);
    await w.close();
  });
});

it('groups, validates and persists each add, then previews and applies dependencies in order', async () => {
  const { w, person } = await world();
  let saves = 0;
  const writer = changeSetWriter(w, 'chat', () => saves++);
  const entity = { kind: 'entity', typeId: person.id, proposed: '---\nname: Mira\n---\nFirst' } as const;
  const first = await writer.add([entity], '');
  expect(first.refs).toEqual(['e1']);
  expect(await listChangeSets(w)).toEqual([first.set]);
  const entityId = 'ref:e1';
  await expect(writer.add([{ kind: 'rename', entityId: 'ref:e2', name: 'X' }], 'bad')).rejects.toThrow('Invalid');
  await writer.add([
    { kind: 'fields', entityId, set: { Title: [{ value: 'Lady', from: '=1/day' }], exists: { from: '=1/day' } } },
    { kind: 'page', entityId, mode: 'append', markdown: 'Second' },
    { kind: 'rename', entityId, name: 'Lady Mira' },
  ], 'Mira');
  const { set, refs } = await writer.add([entity], 'another');
  expect(refs).toEqual(['e2']);
  expect(set.note).toBe('Mira; another');
  expect(set.ops.map(o => o.id)).toEqual(['op1', 'op2', 'op3', 'op4', 'op5']);
  expect(saves).toBe(3);
  expect(await listChangeSets(w)).toEqual([set]);
  const previews = await previewChangeSet(w, set);
  expect(previews.flatMap(p => p.problems)).toEqual([]);
  expect(previews[2]!.diff).toEqual(expect.arrayContaining([{ op: ' ', text: 'First' }, { op: '+', text: 'Second' }]));
  expect((await previewOp(w, set, set.ops[3]!)).title).toContain('Lady Mira');
  expect(C.listEntries(w.index)).toHaveLength(1);
  const partial = await applyChangeSet(w, set, ['op2', 'op5'], () => true);
  expect(partial[1]).toMatchObject({ status: 'skipped', message: expect.stringContaining('op1') });
  expect(remainingOps(set, partial)).toEqual(set.ops.slice(0, 4));
  const hidden = await w.named('gm-index');
  const result = await applyChangeSet(w, set, ['op1', 'op2', 'op3'], (_, id) => !id || !!C.getEntry(w.index, id) || !!C.getEntry(hidden,id));
  expect(result.slice(0, 3).map(r => r.status)).toEqual(['applied', 'applied', 'applied']);
  const pending = { ...set, ops: remainingOps(set, result) };
  expect(isChangeSet(pending)).toBe(true);
  await applyChangeSet(w, pending, ['op4'], () => true);
  const mira = C.listEntries(hidden).find(e => e.name === 'Lady Mira')!;
  expect(mira.exists?.from).toMatchObject({ day: 1 });
  const doc = await w.entity(mira.id);
  const read = () => C.entityToMarkdown(C.mirrorContext(w.index), doc, true);
  expect(read()).toContain('Lady');
  expect(read()).toContain('First\n\nSecond');
  await applyOp(w, { id: 'a', kind: 'fields', entityId: mira.id, set: { Title: null, exists: null } }, new Map());
  await applyOp(w, { id: 'b', kind: 'page', entityId: mira.id, mode: 'replace', markdown: 'Third' }, new Map());
  expect(read()).not.toMatch(/Title:|exists:|First|Second/);
  expect(read()).toContain('Third');
  expect((await writer.add([entity], 'x'.repeat(2100))).set.note).toHaveLength(2000);
  await dropChangeSet(w, set.id);
  expect(await listChangeSets(w)).toEqual([]);
  await w.close();
});

it('reports failures and skips dependants without undoing earlier changes', async () => {
  const { w, id, person } = await world();
  const ops: Op[] = [
    { id: 'a', kind: 'rename', entityId: id, name: 'New' },
    { id: 'b', kind: 'entity', typeId: person.id, ref: 'e1', proposed: '---\nname: No\nRank: 1\n---' },
    { id: 'c', kind: 'trash', entityId: 'ref:e1' },
    { id: 'd', kind: 'trash', entityId: id },
  ];
  const set = { ...meta, ops };
  const results = await applyChangeSet(w, set, ops.map(o => o.id), op => op.id !== 'd');
  expect(results.map(r => r.status)).toEqual(['applied', 'failed', 'skipped', 'failed']);
  expect(results[2]!.message).toContain('b');
  expect(results[3]!.message).toBe('not allowed');
  expect(remainingOps(set, results)).toEqual(ops.slice(1));
  expect(C.listEntries(w.index).map(e => e.name)).toEqual(['New']);
  await w.close();
});

it('previews trash and restore in sequence and detects stale targets', async () => {
  const { w, id } = await world();
  const trash: Op = { id: 't', kind: 'trash', entityId: id };
  const restore: Op = { ...trash, id: 'r', kind: 'restore' };
  const set = { ...meta, ops: [trash, restore] };
  expect((await previewChangeSet(w, set)).map(p => p.stale)).toEqual([false, false]);
  expect(await w.listTrash()).toEqual([]);
  await applyOp(w, trash, new Map());
  expect((await previewOp(w, set, trash)).stale).toBe(true);
  await applyOp(w, restore, new Map());
  expect((await previewOp(w, { ...meta, ops: [] }, restore)).stale).toBe(true);
  await w.close();
});

it('changes type definitions, retains select options and detects missing fields and types', async () => {
  const { w, person, id } = await world();
  const f = C.addField(w.index, person.id, { kind: 'select', label: 'Rank', options: { many: true, choices: ['A'] } });
  const op: Op = { id: 'a', kind: 'type_change', typeId: person.id, remove: [person.fields[0]!.id],
    choices: [{ fieldId: f.id, choices: ['B'] }], add: [{ label: 'Age', kind: 'number' }] };
  const set = { ...meta, ops: [op] };
  expect((await previewOp(w, set, op)).diff).toContainEqual({ op: '+', text: 'field: Age (number)' });
  await applyOp(w, op, new Map());
  expect(C.getType(w.index, person.id)?.fields[0]?.options).toEqual({ many: true, choices: ['B'] });
  expect((await previewOp(w, set, op)).stale).toBe(true);
  expect((await previewOp(w, set, { ...op, typeId: 'missing' })).stale).toBe(true);
  const bad = await previewOp(w, set, { kind: 'fields', id: 'b', entityId: id, set: { Title: null, exists: 4, Age: 'old' } });
  expect(bad.stale).toBe(true);
  expect(bad.problems).toHaveLength(3);
  await w.close();
});

it('migrates 8a records and rejects invalid sets and malformed operations', async () => {
  const { w, person, id } = await world();
  const old = [
    { kind: 'entity', typeId: person.id, proposed: 'Mira' },
    { kind: 'edit', entityId: id, base: '', proposed: 'New' },
    { kind: 'type', def: person },
  ];
  for (const op of old) await w.putLocal('proposal', op.kind, { ...meta, ...op, id: op.kind });
  const sets = await listChangeSets(w);
  expect(sets.map(s => s.ops[0]?.kind)).toEqual(['entity', 'edit', 'type']);
  expect(sets[0]!.ops[0]).toMatchObject({ ref: 'e1', id: 'op1' });
  const op = sets[0]!.ops[0]!;
  expect(isChangeSet({ ...meta, ops: [op, op] })).toBe(false);
  expect(isChangeSet({ ...meta, ops: [op, { ...op, id: 'other' }] })).toBe(false);
  expect(isChangeSet({ ...meta, ops: [] })).toBe(false);
  expect(isOp({ ...op, proposed: 'x'.repeat(200001) })).toBe(false);
  expect(isOp({ kind: 'fields', id, entityId: id, set: { X: undefined } })).toBe(false);
  expect(isOp({ kind: 'type_change', id, typeId: id, choices: [{}] })).toBe(false);
  await w.close();
});

it('validates pin shapes, bounds, sizes and ref order, and adjusts only proposed coordinates', () => {
  const pin = C.newId();
  const add = { pin, entity: 'ref:e1', x: 0, y: 1 };
  const op: Op = { kind: 'pins', id: 'p', mapId: 'm', add: [add], move: [{ pin: 'm', x: 1, y: 0 }] };
  const create: Op = { kind: 'entity', id: 'a', ref: 'e1', typeId: 'person', proposed: 'Mira' };
  const set = { ...meta, ops: [create, op] };
  expect(isChangeSet(set)).toBe(true);
  expect(isChangeSet({ ...set, ops: [op, create] })).toBe(false);
  expect(isOp({ ...op, add: Array(200).fill(add) })).toBe(true);
  for (const patch of [{ mapId: '' }, { entityId: 'x' }, { add: [], move: [] }, { add: [{}] }, { remove: [''] },
    { add: [{ ...add, pin: 'bad' }] }, { add: Array(201).fill(add) }, { move: Array(201).fill(add) }, { remove: Array(201).fill(pin) }])
    expect(isOp({ ...op, ...patch })).toBe(false);
  for (const x of [-1, 1.01, NaN, Infinity, '0']) {
    expect(isOp({ ...op, add: [{ ...add, x }] })).toBe(false);
    expect(isOp({ ...op, move: [{ ...add, y: x }] })).toBe(false);
  }
  const dragged = setPinPosition(setPinPosition(set, 'p', pin, 0.12346, -1), 'p', 'm', 3, 0.34567);
  expect(dragged.ops[1]).toMatchObject({ add: [{ ...add, x: 0.1235, y: 0 }], move: [{ pin: 'm', x: 1, y: 0.3457 }] });
  expect(op.add![0]!.y).toBe(1);
  expect(() => setPinPosition(set, 'a', pin, 0, 0)).toThrow('not found');
  expect(() => setPinPosition(set, 'p', 'absent', 0, 0)).toThrow('not found');
  expect(() => setPinPosition(set, 'p', pin, NaN, 0)).toThrow('coordinates');
});

it('previews all pin states and applies one transaction to a tracked map, freeing removed entities', async () => {
  const { w, person, id } = await world();
  const doc = await w.createEntity(C.ensureMapType(w.index).id, 'Coast');
  const mapId = C.entityMeta(doc).id;
  const map = doc.getMap('map');
  const hash = 'a'.repeat(64);
  map.set('base', { kind: 'image', hash });
  const point = (entityId: string) => ({ type: 'Point', entityId, coordinates: [0, 1] });
  const keep = C.newId(), move = C.newId(), remove = C.newId(), pin = C.newId();
  map.set('pin:' + keep, point(C.entityMeta(await w.createEntity(person.id, 'Mira')).id));
  map.set('pin:' + move, point(C.entityMeta(await w.createEntity(person.id, 'Ashford')).id));
  map.set('pin:' + remove, point(id));
  const op: Op = { id: 'p', kind: 'pins', mapId, add: [{ pin, entity: id, x: 0.412, y: 0.233 }],
    move: [{ pin: move, x: 0.5, y: 0.5 }], remove: [remove] };
  let writes = 0;
  map.observe(() => writes++);
  const preview = await previewOp(w, { ...meta, ops: [op] }, op);
  expect(preview).toMatchObject({ title: 'Pins on Coast', stale: false, problems: [], map: { mapId, hash } });
  expect(preview.map?.pins).toEqual(expect.arrayContaining([
    expect.objectContaining({ pin: keep, state: 'keep', name: 'Mira' }),
    expect.objectContaining({ pin: move, state: 'move', from: [0, 1], x: 0.5, y: 0.5 }),
    expect.objectContaining({ pin: remove, state: 'remove' }), expect.objectContaining({ pin, state: 'add' }),
  ]));
  expect(preview.diff).toEqual(expect.arrayContaining([{ op: '+', text: 'pin Velk at 0.412, 0.233' },
    { op: ' ', text: '~ move Ashford to 0.5, 0.5' }, { op: '-', text: 'pin Velk' }]));
  for (const patch of [{ remove: [] }, { remove: [remove, remove] }, { move: [{ pin: remove, x: 1, y: 0 }] },
    { remove: ['absent'] }, { move: [{ pin: 'absent', x: 1, y: 0 }] },
    ...[{ pin: keep }, { entity: 'missing' }, { x: 2 }].map(p => ({ add: [{ ...op.add![0]!, ...p }] }))])
    expect((await applyOp(w, { ...op, ...patch }, new Map())).length).toBeGreaterThan(0);
  await expect(applyOp(w, { ...op, mapId: id }, new Map())).rejects.toThrow('Unknown map');
  expect(writes).toBe(0);
  expect(await applyOp(w, op, new Map())).toEqual([]);
  expect(writes).toBe(1);
  expect(map.has('pin:' + remove)).toBe(false);
  expect(map.get('pin:' + move)).toMatchObject({ coordinates: [0.5, 0.5] });
  expect(map.get('pin:' + pin)).toEqual({ ...point(id), coordinates: [0.412, 0.233] });
  await w.close();
});

it('resolves pin refs during draft replay, selection and partial acceptance', async () => {
  const { w, person } = await world();
  const mapId = C.entityMeta(await w.createEntity(C.ensureMapType(w.index).id, 'Coast')).id;
  const add = { pin: C.newId(), entity: 'ref:e1', x: 0, y: 1 };
  const { set } = await changeSetWriter(w, 'chat').add([
    { kind: 'entity', typeId: person.id, proposed: '---\nname: Mira\n---' },
    { kind: 'pins', mapId, add: [add] },
    { kind: 'pins', mapId, add: [{ ...add, pin: C.newId() }] },
  ], '');
  const previews = await previewChangeSet(w, set);
  expect(previews[1]?.map).toMatchObject({ hash: null, pins: [{ name: 'Mira' }] });
  expect(previews[2]?.problems[0]).toContain('already pinned');
  expect((await applyChangeSet(w, set, ['op2'], () => true))[1]?.status).toBe('skipped');
  await w.close();
  const again = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
  const results = await applyChangeSet(again, set, ['op1', 'op2'], (op, id) => op.kind !== 'pins' || id === mapId);
  expect(results[1]?.status).toBe('applied');
  expect(remainingOps(set, results)).toMatchObject([{ add: [{ entity: results[0]!.message }] }]);
  await again.close();
  const last = await WorldStore.open(w.dir, nodePlatform, { snapshotOnOpen: false });
  expect(C.mapPins(await last.entity(mapId))[0]?.[1].entityId).toBe(results[0]!.message);
  await last.close();
});

it('drafts a private NPC, edits GM prose and gates reads',async()=>{
  const {w,person} = await world();
  try {
    const {worldTools} = await import('../src/world-tools.js');
    const f = C.addField(w.index,person.id,{label:'Lie',kind:'text',gmOnly:true});
    const op:Op = {kind:'entity',id:'a',ref:'e1',typeId:person.id,
      proposed:'---\nname: Luna\ngm:\n  Lie: Crown\n---\nPublic\n\n:::secret\nMoon\n:::'};
    expect((await previewOp(w,{...meta,ops:[]},op)).problems).toEqual([]);
    const gm = await w.named('gm-index');
    expect(C.listEntries(gm)).toHaveLength(0);
    const refs = new Map<string,string>();
    expect(await applyOp(w,op,refs)).toEqual([]);
    const id = refs.get('e1')!;
    expect(C.getEntry(w.index,id)).toBeUndefined();
    expect(C.getEntry(gm,id)?.name).toBe('Luna');
    const g = await w.named('entity/'+id+'/gm');
    expect(C.getFieldValues(g)[f.id]).toBe('Crown');
    const tools = worldTools({world:w,visible:()=>true,audience:{role:'gm'}});
    const read = ()=>tools.find(t=>t.name==='read_entity')!.run({id});
    const base = String(await read());
    expect(base).toContain(':::secret\nMoon');
    const edit:Op = {kind:'edit',id:'b',entityId:id,base,proposed:base.replace('Moon','Sun')};
    expect((await previewOp(w,{...meta,ops:[]},edit)).problems).toEqual([]);
    expect(C.entityBody(g).toString()).toContain('Moon');
    expect(await applyOp(w,edit,refs)).toEqual([]);
    expect(await read()).toContain('Sun');
    expect(C.entityBody(await w.entity(id)).toString()).not.toContain('Sun');
    const viewer = worldTools({world:w,visible:()=>true,audience:{role:'viewer'}});
    await expect(viewer.find(t=>t.name==='read_entity')!.run({id})).rejects.toThrow();
  } finally { await w.close(); }
});
