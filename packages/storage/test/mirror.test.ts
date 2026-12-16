import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  MAP_TYPE, addType, ensureMapType, entityBody, getEntry, getFieldValues, listEntries, markdownToBody, mirrorContext,
  renameEntity, setField,
} from '@worldstack/core';
import { WorldStore } from '../src/index.js';
import type { MirrorOptions } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

async function setup(options: MirrorOptions = {}) {
  const dir = await tempDir();
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  addType(world.index, { name: 'Location', icon: '', color: '', fields: [] });
  const person = addType(world.index, {
    name: 'Character', icon: '', color: '',
    fields: [{ label: 'Title', kind: 'text' }, { label: 'Home', kind: 'link' }],
  });
  const port = await world.createEntity(listTypeId(world, 'Location'), 'Port Sel');
  const aria = await world.createEntity(person.id, 'Aria Varn');
  const field = (label: string) => person.fields.find((f) => f.label === label)!.id;
  const id = (doc: Y.Doc) => doc.getMap('meta').get('id') as string;
  setField(world.index, aria, field('Title'), 'Warden');
  setField(world.index, aria, field('Home'), [id(port)]);
  entityBody(aria).insert(0, markdownToBody('Keeps the [[Port Sel]] light.\n\nSecond paragraph.', mirrorContext(world.index)));
  await world.flush();
  const mirror = world.mirror({ delayMs: 10_000, ...options });
  await mirror.start();
  const file = (p: string) => readFile(join(dir, p), 'utf8');
  /** Lets the app's writes reach the mirror, as the debounce would. */
  const settle = async () => {
    await world.flush();
    await mirror.flush();
  };
  return { dir, world, person, port, aria, field, id, mirror, file, settle };
}

function listTypeId(world: WorldStore, name: string): string {
  const types = world.index.getMap<Y.Map<unknown>>('types');
  return [...types.values()].find((t) => t.get('name') === name)!.get('id') as string;
}

describe('mirror export', () => {
  it('writes one file per entity, plus type definitions', async () => {
    const { dir, aria, id, file, world, mirror } = await setup();
    expect((await readdir(dir)).sort()).toEqual(['.worldstack', 'Character', 'Location', '_types']);
    expect(await file('Character/Aria Varn.md')).toBe(`---
id: ${id(aria)}
type: Character
Title: Warden
Home: "[[Port Sel]]"
---

Keeps the [[Port Sel]] light.

Second paragraph.
`);
    expect(await file('Location/Port Sel.md')).toContain('type: Location\n');
    expect(await file('_types/Character.yaml')).toContain('- label: Title\n    kind: text\n');
    await mirror.stop();
    await world.close();
  });

  it('rewrites on edits, moves on rename, removes on trash, and renames links elsewhere', async () => {
    const { dir, world, aria, port, id, field, file, settle, mirror } = await setup();
    setField(world.index, aria, field('Title'), 'Captain');
    await settle();
    expect(await file('Character/Aria Varn.md')).toContain('Title: Captain\n');
    renameEntity(world.index, port, 'Port Selune');
    await settle();
    expect(await readdir(join(dir, 'Location'))).toEqual(['Port Selune.md']);
    expect(await file('Character/Aria Varn.md')).toContain('Home: "[[Port Selune]]"');
    await world.trashEntity(id(aria));
    await settle();
    expect(await readdir(join(dir, 'Character'))).toEqual([]);
    await mirror.stop();
    await world.close();
  });

  it('gives clashing names their own files and keeps the exact name in the file', async () => {
    const { dir, world, person, settle, file, mirror } = await setup();
    await world.createEntity(person.id, 'Aria Varn');
    await world.createEntity(person.id, 'A/B');
    await settle();
    expect((await readdir(join(dir, 'Character'))).sort()).toEqual(['A_B.md', 'Aria Varn (2).md', 'Aria Varn.md']);
    expect(await file('Character/Aria Varn (2).md')).toContain('name: Aria Varn\n');
    expect(await file('Character/A_B.md')).toContain('name: A/B\n');
    await mirror.stop();
    await world.close();
  });

  it('writes a map sidecar', async () => {
    const { world, port, id, settle, file, mirror } = await setup();
    ensureMapType(world.index);
    const map = await world.createEntity(MAP_TYPE, 'Coast');
    map.getMap('map').set('pin:019b0000-0000-7000-8000-000000000001', { type: 'Point', coordinates: [0.5, 0.5], entityId: id(port) });
    await settle();
    expect(JSON.parse(await file('Map/Coast.map.json'))).toEqual({
      base: null,
      pins: [{ id: '019b0000-0000-7000-8000-000000000001', at: [0.5, 0.5], entity: '[[Port Sel]]' }],
    });
    await mirror.stop();
    await world.close();
  });
});

describe('mirror import', () => {
  it('merges an external edit with a concurrent edit in the app', async () => {
    const { dir, world, aria, field, file, settle, mirror } = await setup();
    const path = join(dir, 'Character/Aria Varn.md');
    const text = await file('Character/Aria Varn.md');
    // the app edits the first paragraph and the title while the user edits the second paragraph in the file
    entityBody(aria).delete(0, 1);
    entityBody(aria).insert(0, markdownToBody('Keeps the light, edited in the app.', mirrorContext(world.index)));
    await writeFile(path, text.replace('Second paragraph.', 'Second paragraph, edited in the file.'));
    await settle(); // the app's write must not overwrite the user's file
    expect(await file('Character/Aria Varn.md')).toContain('edited in the file');
    await mirror.scan();
    expect(getFieldValues(aria)[field('Title')]).toBe('Warden');
    expect((await file('Character/Aria Varn.md')).split('---\n')[2]).toBe(
      '\nKeeps the light, edited in the app.\n\nSecond paragraph, edited in the file.\n',
    );
    expect(mirror.problems.size).toBe(0);
    await mirror.stop();
    await world.close();
  });

  it('creates an entity from a new file and writes its id back', async () => {
    const { dir, world, file, mirror } = await setup();
    await writeFile(join(dir, 'Location/Ember Hold.md'), 'A fortress on [[Port Sel]].\n');
    await mirror.scan();
    const hold = listEntries(await world.named('gm-index')).find((e) => e.name === 'Ember Hold')!;
    expect(getEntry(world.index,hold.id)).toBeUndefined();
    expect(hold.typeId).toBe(listTypeId(world, 'Location'));
    expect(await file('Location/Ember Hold.md')).toBe(`---\nid: ${hold.id}\ntype: Location\n---\n\nA fortress on [[Port Sel]].\n`);
    await mirror.stop();
    await world.close();
  });

  it('trashes the entity of a deleted file and renames on a renamed file', async () => {
    const { dir, world, aria, port, id, file, mirror } = await setup();
    await rename(join(dir, 'Character/Aria Varn.md'), join(dir, 'Character/Aria Hale.md'));
    await rm(join(dir, 'Location/Port Sel.md'));
    await mirror.scan();
    expect(getEntry(world.index, id(aria))!.name).toBe('Aria Hale');
    expect(getEntry(world.index, id(port))).toBeUndefined();
    expect((await world.listTrash()).map((t) => t.name)).toEqual(['Port Sel']);
    expect(await readdir(join(dir, 'Character'))).toEqual(['Aria Hale.md']);
    // the link keeps the trashed entity's id, so restoring it brings the link back
    expect(await file('Character/Aria Hale.md')).toContain(`Home: "[[${id(port)}]]"`);
    await mirror.stop();
    await world.close();
  });

  it('leaves an unreadable file alone, reports it, and imports it once fixed', async () => {
    const { dir, world, aria, field, file, settle, mirror } = await setup();
    const path = join(dir, 'Character/Aria Varn.md');
    const good = await file('Character/Aria Varn.md');
    const bad = good.replace('Title: Warden', 'Title: [oops');
    await writeFile(path, bad);
    await mirror.scan();
    setField(world.index, aria, field('Title'), 'Changed in app');
    await settle();
    expect(await file('Character/Aria Varn.md')).toBe(bad);
    expect(mirror.problems.get('Character/Aria Varn.md')![0]).toMatch(/^cannot read this file/);
    await writeFile(path, good.replace('Title: Warden', 'Title: Fixed'));
    await mirror.scan();
    expect(getFieldValues(aria)[field('Title')]).toBe('Fixed');
    expect(mirror.problems.size).toBe(0);
    await mirror.stop();
    await world.close();
  });

  it('keeps a file with an invalid value as written and reports it', async () => {
    const { dir, world, aria, field, file, mirror } = await setup();
    const path = join(dir, 'Character/Aria Varn.md');
    const text = (await file('Character/Aria Varn.md')).replace('[[Port Sel]]"', '[[Nowhere]]"').replace('Warden', 'Captain');
    await writeFile(path, text);
    await mirror.scan();
    expect(getFieldValues(aria)[field('Title')]).toBe('Captain');
    expect(mirror.problems.get('Character/Aria Varn.md')).toEqual(['Home: no entity named [[Nowhere]]']);
    expect(await file('Character/Aria Varn.md')).toBe(text);
    await mirror.stop();
    await world.close();
  });

  it('puts the app version back over files the user may not edit', async () => {
    const { dir, world, file, mirror } = await setup({ canWrite: () => false });
    const original = await file('Character/Aria Varn.md');
    await writeFile(join(dir, 'Character/Aria Varn.md'), original.replace('Warden', 'Hacked'));
    await rm(join(dir, 'Location/Port Sel.md'));
    await writeFile(join(dir, 'Location/New.md'), 'hello');
    await mirror.scan();
    expect(await file('Character/Aria Varn.md')).toBe(original);
    expect(await file('Location/Port Sel.md')).toContain('type: Location');
    expect(listEntries(world.index)).toHaveLength(2);
    await mirror.stop();
    await world.close();
  });

  it('rewrites a mirror that disappeared instead of trashing everything', async () => {
    const { dir, world, file, mirror } = await setup();
    await rm(join(dir, 'Character'), { recursive: true });
    await rm(join(dir, 'Location'), { recursive: true });
    await mirror.scan();
    expect(listEntries(world.index)).toHaveLength(2);
    expect(await file('Character/Aria Varn.md')).toContain('Title: Warden');
    await mirror.stop();
    await world.close();
  });

  it('applies pin edits from a map sidecar', async () => {
    const { dir, world, aria, id, settle, mirror } = await setup();
    ensureMapType(world.index);
    const map = await world.createEntity(MAP_TYPE, 'Coast');
    await settle();
    await writeFile(join(dir, 'Map/Coast.map.json'), JSON.stringify({ base: null, pins: [{ at: [0.2, 0.3], entity: '[[Aria Varn]]' }] }));
    await mirror.scan();
    expect([...map.getMap('map').values()]).toEqual([{ type: 'Point', coordinates: [0.2, 0.3], entityId: id(aria) }]);
    await mirror.stop();
    await world.close();
  });
});

it('tracks private files without publishing the entry',async()=>{
  const C = await import('@worldstack/core');
  const {WorldStore} = await import('../src/index.js');
  const {nodePlatform} = await import('../src/node.js');
  const {tempDir} = await import('./helpers.js');
  const dir = await tempDir();
  const w = await WorldStore.create(dir,{name:'I'},nodePlatform);
  const t = C.addType(w.index,{name:'Hero',icon:'',color:'',fields:[]});
  const id = C.entityMeta(await w.createTableEntity(t.id,'East')).id;
  const g = await w.named('entity/'+id+'/gm');
  C.entityBody(g).insert(0,C.markdownToBody('Cipher',C.mirrorContext(w.index)));
  const m = w.mirror({canWrite:()=>true});
  try {
    await m.start();
    await m.stop();
    const text = new TextDecoder().decode(await nodePlatform.fs.readFile(dir+'/Hero/East.md'));
    expect(text).toContain(':::secret\nCipher');
    expect(C.getEntry(w.index,id)).toBeUndefined();
  } finally { await w.close(); }
});

it('regenerates player snapshots on a role change without importing the GM export', async () => {
  const C = await import('@worldstack/core');
  let audience: import('@worldstack/core').Audience = {role:'owner'};
  const {world,person,mirror,file,settle} = await setup({audience:()=>audience});
  try {
    const doc = await world.createTableEntity(person.id,'Moth');
    const id = C.entityMeta(doc).id;
    const g = await world.named('entity/'+id+'/gm');
    const entry = C.getEntry(await world.named('gm-index'),id)!;
    C.entityBody(doc).insert(0,markdownToBody('Snapshot',mirrorContext(world.index)));
    await C.share(g,await world.named('known/p'),'p',id,{kind:'entity',entry,doc});
    C.entityBody(g).insert(0,markdownToBody('Private',mirrorContext(world.index)));
    await settle();
    expect(await file('Character/Moth.md')).toContain('Private');
    audience = {role:'player',userId:'p'};
    await mirror.scan();
    const text = await file('Character/Moth.md');
    expect(text).toContain(':::known');
    expect(text).toContain('Snapshot');
    expect(text).not.toContain('Private');
    expect(C.getEntry(world.index,id)).toBeUndefined();
  } finally { await mirror.stop(); await world.close(); }
});
