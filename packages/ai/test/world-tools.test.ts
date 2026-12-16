// packages/ai/test/world-tools.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import type { Proposal } from '../src/proposals.js';
import { worldTools } from '../src/world-tools.js';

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
  const saved: Proposal[] = [];
  const tools = worldTools({
    world,
    visible: (e) => e.id !== hidden,
    propose: { author: 'chat', save: async (p) => void saved.push(p) },
  });
  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input);

  expect(tools.map((t) => t.name)).toEqual(['search', 'list_types', 'list_entities', 'read_entity', 'timeline', 'propose_edit', 'propose_entity', 'propose_type']);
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
  expect(saved.map((p) => p.kind)).toEqual(['edit', 'entity', 'type']);
  expect(C.listEntries(world.index)).toHaveLength(2);

  expect(worldTools({ world, visible: () => true }).map((t) => t.name)).not.toContain('propose_edit');
  await world.close();
});
