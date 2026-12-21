// packages/ai/test/table.test.ts
import { describe, expect, it } from 'vitest';
import { BUDGET, cellsForSize, rateEncounter } from '../src/table/encounter.js';

describe('rateEncounter', () => {
  it('uses the SRD 5.2 per-character budget, summed per character', () => {
    expect(BUDGET[5]).toEqual([500, 750, 1100]);
    expect(BUDGET[20]).toEqual([6400, 13200, 22000]);
    // Four level-5 characters: low 2000, moderate 3000, high 4400.
    const r = rateEncounter([5, 5, 5, 5], [{ xp: 1100, cr: 4, count: 2 }, { xp: 450, cr: 2, count: 1 }]);
    expect(r).toMatchObject({ total: 2650, budget: { low: 2000, moderate: 3000, high: 4400 }, difficulty: 'moderate' });
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 1800, cr: 5, count: 2 }]).difficulty).toBe('high');
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 1100, cr: 4, count: 1 }]).difficulty).toBe('low');
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 5000, cr: 9, count: 1 }]).difficulty).toBe('beyond high');
    expect(rateEncounter([5, 5, 5, 5], [{ xp: 100, cr: 0.5, count: 1 }]).difficulty).toBe('below low');
    // Mixed levels: each character brings their own level's budget.
    expect(rateEncounter([1, 3], []).budget).toEqual({ low: 200, moderate: 300, high: 500 });
  });

  it('warns about crowds, out-of-depth creatures and too many stat blocks', () => {
    const r = rateEncounter([2, 2], [{ xp: 10, cr: 0, count: 5 }, { xp: 450, cr: 3, count: 1 }, { xp: 50, cr: 0.25, count: 1 }, { xp: 25, cr: 0.125, count: 1 }]);
    expect(r.notes).toEqual([
      'More than two creatures per character: include fragile ones that drop quickly.',
      'A creature above the party level can take a character out in one action.',
      'Four different stat blocks are a lot to run at once.',
    ]);
  });

  it('rejects impossible parties and maps sizes to cells', () => {
    expect(() => rateEncounter([], [])).toThrow('party');
    expect(() => rateEncounter([21], [])).toThrow('level');
    expect(['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan', undefined].map(cellsForSize)).toEqual([1, 1, 1, 2, 3, 4, 1]);
  });
});

import * as Y from 'yjs';
import * as C from '@worldstack/core';
import { mulberry32, pick } from '../src/table/random.js';
import { BANNED_NAMES, drawSeeds, isOverusedName, worldFacts } from '../src/table/seeds.js';

describe('seeds', () => {
  it('draws repeatably from a seed and never repeats within one draw', () => {
    const a = pick(mulberry32(7), [1, 2, 3, 4, 5, 6], 3);
    expect(pick(mulberry32(7), [1, 2, 3, 4, 5, 6], 3)).toEqual(a);
    expect(new Set(a).size).toBe(3);
    expect(pick(mulberry32(1), [1, 2], 5)).toHaveLength(2);
  });

  it('collects facts from the world and mixes them with inspiration', () => {
    const index = new Y.Doc();
    C.initWorld(index, { name: 'Ashfall' });
    const place = C.addType(index, { name: 'Location', icon: 'map-pin', color: '#000000', fields: [] });
    const faction = C.addType(index, { name: 'Faction', icon: 'shield', color: '#000000', fields: [] });
    C.createEntity(index, place.id, 'Saltmarsh Docks');
    C.createEntity(index, faction.id, 'The Gilded Hand');
    const facts = worldFacts(index, () => true);
    expect(facts).toEqual(expect.arrayContaining(['Location: Saltmarsh Docks', 'Faction: The Gilded Hand']));
    const seeds = drawSeeds(mulberry32(3), facts);
    expect(seeds.facts.length).toBeGreaterThan(0);
    expect(seeds.facts.every((f) => facts.includes(f))).toBe(true);
    expect(seeds.inspiration).toHaveLength(2);
  });

  it('flags overused names', () => {
    expect(BANNED_NAMES.length).toBeGreaterThan(10);
    expect(isOverusedName('Elara Moonwhisper')).toBe(true);
    expect(isOverusedName('Odo Brask')).toBe(false);
  });
});

import { placeTokens } from '../src/table/place.js';

describe('placeTokens', () => {
  const grid = { kind: 'square' as const, size: 50, x: 0, y: 0, feet: 5 };

  it('places every creature on distinct grid cells inside the image, in the right third', () => {
    const tokens = placeTokens(grid, 1000, 600, [
      { label: 'Goblin', count: 3, cells: 1, statblock: 'srd-2024_goblin-warrior' },
      { label: 'Ogre', count: 1, cells: 2, statblock: 'srd-2024_ogre' },
    ], () => 'id');
    expect(tokens).toHaveLength(4);
    expect(tokens.map((t) => t.label)).toEqual(['Goblin 1', 'Goblin 2', 'Goblin 3', 'Ogre']);
    expect(new Set(tokens.map((t) => `${t.x},${t.y}`)).size).toBe(4);
    for (const t of tokens) {
      expect(t.x).toBeGreaterThanOrEqual(600);
      expect(t.x).toBeLessThanOrEqual(1000);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThanOrEqual(600);
    }
    expect(tokens[3]).toMatchObject({ cells: 2, ref: { kind: 'statblock', id: 'srd-2024_ogre' } });
  });

  it('works without a grid', () => {
    expect(placeTokens(null, 500, 500, [{ label: 'Wolf', count: 2, cells: 1, statblock: 'w' }], () => 'x')).toHaveLength(2);
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { checkEncounterCard, checkNpcCard } from '../src/table/cards.js';
import { recentGenerated, recordGenerated, HISTORY_LIMIT } from '../src/table/history.js';
import { loadParty, partyLevels, saveParty } from '../src/table/party.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-table-'));
  dirs.push(dir);
  return WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
}
const npc = { name: 'Odo Brask', role: 'harbour clerk', look: 'ink to the elbows', voice: 'counts under his breath', want: 'a transfer inland', secret: 'forges manifests', stall: 'insists on paperwork for everything', links: [] };

describe('cards', () => {
  it('accepts complete cards and explains what is wrong with others', () => {
    expect(checkNpcCard(npc)).toEqual([]);
    expect(checkNpcCard({ ...npc, name: 'Elara Vane' })).toEqual(['name: "Elara Vane" is an overused name; choose something less common']);
    expect(checkNpcCard({ ...npc, want: '' })).toEqual(['want: required']);
    const enc = { title: 'Dock ambush', hook: 'h', monsters: [{ id: 'm', name: 'Thug', count: 3, role: 'r', tactics: 't' }], terrain: ['crates'], twist: 'x' };
    expect(checkEncounterCard(enc)).toEqual([]);
    expect(checkEncounterCard({ ...enc, monsters: [{ ...enc.monsters[0], count: 0 }] })).toEqual(['monsters[0].count: a whole number from 1 to 30']);
  });
});

describe('history and party', () => {
  it('keeps the latest generations up to the limit', async () => {
    const world = await store();
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) await recordGenerated(world, { kind: 'npc', name: `N${i}`, monsters: [], twist: '' });
    const recent = await recentGenerated(world, 3);
    expect(recent.map((r) => r.name)).toEqual([`N${HISTORY_LIMIT + 2}`, `N${HISTORY_LIMIT + 3}`, `N${HISTORY_LIMIT + 4}`]);
    expect((await world.listLocal('generated')).length).toBe(HISTORY_LIMIT);
    await world.close();
  });

  it('reads levels from a Level field and falls back to the stored level', async () => {
    const world = await store();
    const pc = C.addType(world.index, { name: 'Character', icon: 'user', color: '#000000', fields: [{ label: 'Level', kind: 'number' }] });
    const a = await world.createEntity(pc.id, 'Ana');
    C.setField(world.index, a, pc.fields[0]!.id, 6);
    const b = await world.createEntity(pc.id, 'Bo');
    await saveParty(world, [{ entityId: C.entityMeta(a).id, level: 3 }, { entityId: C.entityMeta(b).id, level: 4 }]);
    expect(await loadParty(world)).toHaveLength(2);
    expect(await partyLevels(world)).toEqual([6, 4]);
    await world.close();
  });
});

import { createRequest, tablePrompt, tableTools } from '../src/table/tools.js';
import { openRules } from '../src/rules/db.js';
import { importDocument, refreshDocuments } from '../src/rules/open5e.js';
import { fakeOpen5e } from './fixtures/open5e.js';

describe('table tools', () => {
  it('rates encounters from stat block XP, lists battle maps, and shows validated cards', async () => {
    const world = await store();
    const rules = await openRules(await nodePlatform.openDb(join(dirs[0]!, 'rules.sqlite')));
    await refreshDocuments(rules, fakeOpen5e());
    await importDocument(rules, fakeOpen5e(), 'srd-2024');
    await world.saveBattleMap({ id: 'b1', name: 'Docks', image: 'a'.repeat(64), tags: ['docks', 'night'], grid: null, tokens: [] });
    const cards: unknown[] = [];
    const tools = tableTools({ world, rules, levels: async () => [1, 1, 1, 1], onCard: (c) => void cards.push(c) });
    const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input) as Promise<string>;

    const rating = JSON.parse(await run('rate_encounter', { monsters: [{ id: 'srd-2024_gray-ooze', count: 2 }] }));
    // Four level-1 characters: low 200, moderate 300. Two oozes at 100 XP fit the low budget.
    expect(rating).toMatchObject({ total: 200, difficulty: 'low' });
    await expect(run('rate_encounter', { monsters: [{ id: 'nope', count: 1 }] })).rejects.toThrow('nope');
    await expect(run('rate_encounter', { monsters: [{ id: 'srd-2024_gray-ooze', count: -10 }] })).rejects.toThrow('count');
    expect(JSON.parse(await run('list_battlemaps', { tags: ['docks'] }))).toEqual([{ id: 'b1', name: 'Docks', tags: ['docks', 'night'], grid: 'none' }]);
    expect(JSON.parse(await run('list_battlemaps', { tags: ['forest'] }))).toEqual([]);

    await expect(run('show_npc', { ...npc, name: 'Kael' })).rejects.toThrow('overused');
    await run('show_npc', npc);
    await run('show_encounter', { title: 'Ooze in the bilge', hook: 'h', twist: 't', terrain: [], battlemap: 'b1', monsters: [{ id: 'srd-2024_gray-ooze', name: 'Gray Ooze', count: 2, role: 'r', tactics: 't' }] });
    expect(cards).toHaveLength(2);
    expect((cards[1] as { rating: { difficulty: string } }).rating.difficulty).toBe('low');
    expect((await recentGenerated(world)).map((g) => g.name)).toEqual(['Odo Brask', 'Ooze in the bilge']);
    // An extra kind field cannot turn an NPC card into an encounter card.
    await run('show_npc', { ...npc, name: 'Ilse Varn', kind: 'encounter' });
    expect((cards[2] as { kind: string }).kind).toBe('npc');
    await rules.close();
    await world.close();
  });

  it('edits battle maps: add with entity ref and snap, move, remove, images, atomic rejection', async () => {
    const world = await store();
    const type = C.addType(world.index, { name: 'Person', icon: 'user', color: '#000000', fields: [{ kind: 'image', label: 'Portrait', options: {} }] });
    const doc = await world.createEntity(type.id, 'Aria');
    const hero = C.listEntries(world.index).find((e) => e.name === 'Aria')!;
    const portrait = 'c'.repeat(64);
    C.setField(world.index, doc, C.getType(world.index, type.id)!.fields[0]!.id, portrait);
    const own = await world.putAsset(new Uint8Array([1, 2, 3]), 'png');
    const bg = 'a'.repeat(64);
    await world.saveBattleMap({ id: 'b1', name: 'Docks', image: bg, tags: [], grid: { kind: 'square', size: 70, x: 0, y: 0, feet: 5 }, tokens: [] });
    const tools = tableTools({ world, levels: async () => [], onCard: () => {} });
    const run = (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input) as Promise<string>;
    const read = async () => JSON.parse(await run('read_battlemap', { id: 'b1' }));

    await run('edit_battlemap', { id: 'b1', add: [{ label: 'Aria', x: 80, y: 100, entity: hero.id }, { label: 'Goblin', x: 10, y: 10, color: '#112233' }] });
    let m = await read();
    expect(m.tokens.map((t: { label: string; x: number; y: number; image: unknown }) => [t.label, t.x, t.y, t.image])).toEqual([['Aria', 105, 105, 'entity default'], ['Goblin', 35, 35, null]]);
    const [aria, gob] = m.tokens.map((t: { id: string }) => t.id);

    await run('edit_battlemap', { id: 'b1', move: [{ token: gob, x: 200, y: 200 }], images: [{ token: gob, image: own }] });
    m = await read();
    expect(m.tokens[1]).toMatchObject({ x: 175, y: 175, image: own });
    await run('edit_battlemap', { id: 'b1', images: [{ token: gob, image: null }], remove: [aria], tags: ['x'], grid: null });
    m = await read();
    expect(m).toMatchObject({ tags: ['x'], grid: null });
    expect(m.tokens).toHaveLength(1);
    expect(m.tokens[0].image).toBeNull();

    const before = await world.listBattleMaps();
    await expect(run('edit_battlemap', { id: 'b1', add: [{ label: 'Ok', x: 1, y: 1 }, { label: 'Ghost', x: 1, y: 1, entity: 'nope' }], remove: ['zzz'], images: [{ token: gob, image: 'f'.repeat(64) }] }))
      .rejects.toThrow(/Nothing saved.*add\[1\].*remove\[0\].*images\[0\]/);
    expect(await world.listBattleMaps()).toEqual(before);
    await world.close();
  });

  it('builds the Create request from seeds and history', () => {
    const text = createRequest('need a fight at the docks', { facts: ['Location: Docks'], inspiration: ['twist: the map is wrong on purpose'] },
      [{ id: '1', at: 1, kind: 'npc', name: 'Odo Brask', monsters: ['srd-2024_gray-ooze'], twist: 'x' }]);
    expect(text).toContain('need a fight at the docks');
    expect(text).toContain('Location: Docks');
    expect(text).toContain('Odo Brask');
    expect(text).toContain('srd-2024_gray-ooze');
    expect(tablePrompt([5, 5, 4])).toContain('3 characters, levels 5, 5, 4');
    expect(tablePrompt([])).toContain('no party');
  });
});
