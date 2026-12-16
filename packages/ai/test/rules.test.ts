// packages/ai/test/rules.test.ts
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodePlatform } from '@worldstack/storage/node';
import { listDocuments, openRules, setEnabled } from '../src/rules/db.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
export async function rulesDb() {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-rules-'));
  dirs.push(dir);
  return openRules(await nodePlatform.openDb(join(dir, 'rules.sqlite')));
}

describe('rules database', () => {
  it('creates its tables once and remembers enabled books', async () => {
    const db = await rulesDb();
    await openRules(db);
    await db.run(
      `INSERT INTO documents (key, name, short, gamesystem, publisher, licenses, permalink, enabled) VALUES ('srd-2024','SRD 5.2','SRD 5.2','5e-2024','Wizards of the Coast','CC-BY 4.0','https://x',0)`,
    );
    await setEnabled(db, 'srd-2024', true);
    expect((await listDocuments(db))[0]).toMatchObject({ key: 'srd-2024', enabled: true, fetched: null });
    await db.close();
  });
});

import { attribution, citation, crText } from '../src/rules/attribution.js';
import { entryText, statblockText } from '../src/rules/statblock.js';
import { drake, grappled, ooze } from './fixtures/open5e.js';

describe('text', () => {
  it('formats challenge ratings, citations and attributions', () => {
    expect([0, 0.125, 0.25, 0.5, 1, 17].map(crText)).toEqual(['0', '1/8', '1/4', '1/2', '1', '17']);
    expect(citation('srd-2024', 'System Reference Document 5.2', 'Grappling')).toBe('SRD 5.2 · Grappling');
    expect(citation('tob', 'Tome of Beasts', 'Ash Drake')).toBe('Tome of Beasts · Ash Drake');
    expect(attribution({ key: 'srd-2024', name: 'System Reference Document 5.2', publisher: 'Wizards of the Coast', licenses: 'CC-BY 4.0', permalink: 'https://x' }))
      .toContain('Creative Commons Attribution 4.0');
    expect(attribution({ key: 'tob', name: 'Tome of Beasts', publisher: 'Kobold Press', licenses: 'OGL 1.0a', permalink: 'https://k' }))
      .toBe('Tome of Beasts by Kobold Press. Open Game License 1.0a content. https://k');
  });

  it('writes a readable statblock', () => {
    const text = statblockText(ooze);
    for (const part of ['Gray Ooze', 'Medium Ooze, unaligned', 'AC 9 (natural armor)', 'HP 22 (3d8 + 9)', 'Speed 10 ft., climb 10 ft.',
      'STR 12 (+1)', 'DEX 6 (−2)', 'Skills Stealth +2', 'Resistances acid, cold, fire', 'Senses blindsight 60 ft., passive Perception 8',
      'CR 1/2 (100 XP)', 'Amorphous.', 'Actions', 'Pseudopod.'])
      expect(text).toContain(part);
    expect(statblockText(drake)).toContain('Ash Breath (Recharge 6).');
    expect(entryText('condition', grappled)).toBe("A Grappled creature's Speed is 0.");
  });
});

import { importDocument, refreshDocuments } from '../src/rules/open5e.js';
import { fakeOpen5e } from './fixtures/open5e.js';

describe('import', () => {
  it('lists books, enables only SRD 5.2 by default, and imports every page of a book', async () => {
    const db = await rulesDb();
    const log: string[] = [];
    const fetch = fakeOpen5e(log);
    await refreshDocuments(db, fetch);
    expect((await listDocuments(db)).map((d) => [d.key, d.enabled])).toEqual([['srd-2024', true], ['tob', false]]);
    const progress: string[] = [];
    await importDocument(db, fetch, 'srd-2024', (p) => progress.push(p));
    expect(log).toContain('creatures/?document__key=srd-2024&format=json&limit=200&page=2');
    const rows = await db.all<{ id: string; kind: string; cr: number | null }>('SELECT id, kind, cr FROM entries ORDER BY id');
    expect(rows.map((r) => r.id)).toEqual(['srd-2024_cloak-of-elvenkind', 'srd-2024_goblin-warrior', 'srd-2024_grappled', 'srd-2024_grappling', 'srd-2024_gray-ooze']);
    expect(progress.at(-1)).toBe('5 entries');
    expect((await listDocuments(db))[0]!.fetched).toBeGreaterThan(0);

    // A second import replaces the book; a failing one leaves it untouched.
    await importDocument(db, fetch, 'srd-2024');
    expect((await db.all('SELECT id FROM entries')).length).toBe(5);
    await expect(importDocument(db, async () => { throw new Error('offline'); }, 'srd-2024')).rejects.toThrow('offline');
    expect((await db.all('SELECT id FROM entries')).length).toBe(5);
    await db.close();
  });

  it('refuses next links that leave the Open5e API', async () => {
    const db = await rulesDb();
    await refreshDocuments(db, fakeOpen5e());
    const evil = async (path: string) =>
      JSON.stringify({ results: [], next: path.startsWith('creatures') ? 'https://evil.example/v2/creatures/?page=2' : null });
    await expect(importDocument(db, evil, 'srd-2024')).rejects.toThrow('Unexpected');
    // A reply without a results list is an error, not an empty last page.
    await expect(importDocument(db, async () => '{}', 'srd-2024')).rejects.toThrow('Unexpected');
    await db.close();
  });
});

import { orQuery, rulesPrompt, rulesTools } from '../src/rules/tools.js';

describe('tools', () => {
  async function loaded() {
    const db = await rulesDb();
    const fetch = fakeOpen5e();
    await refreshDocuments(db, fetch);
    await importDocument(db, fetch, 'srd-2024');
    await importDocument(db, fetch, 'tob');
    const tools = rulesTools(db);
    const run = async (name: string, input: unknown) => tools.find((t) => t.name === name)!.run(input) as Promise<string>;
    return { db, run };
  }

  it('makes safe OR queries', () => {
    expect(orQuery('can a "grappled" creature cast?')).toBe('"can" OR "a" OR "grappled" OR "creature" OR "cast?"');
    expect(orQuery('  ')).toBeNull();
  });

  it('searches and reads only enabled books, with citations', async () => {
    const { db, run } = await loaded();
    const hits = JSON.parse(await run('search_rules', { query: 'grappled speed' }));
    expect(hits[0]).toMatchObject({ id: 'srd-2024_grappled', cite: 'SRD 5.2 · Grappled', kind: 'condition' });
    expect(JSON.parse(await run('search_rules', { query: 'drake' }))).toEqual([]);
    expect(await run('get_rule', { id: 'srd-2024_grappling' })).toMatch(/^SRD 5\.2 · Grappling\n/);
    await expect(run('get_rule', { id: 'tob_ash-drake' })).rejects.toThrow('not in the enabled');
    await setEnabled(db, 'tob', true);
    expect(await run('get_statblock', { id: 'tob_ash-drake' })).toContain('CR 4 (1100 XP)');
    await db.close();
  });

  it('caps result counts at 1 to 20', async () => {
    const { db, run } = await loaded();
    const query = 'grappled ooze drake';
    expect((JSON.parse(await run('search_rules', { query })) as unknown[]).length).toBeGreaterThan(1);
    expect(JSON.parse(await run('search_rules', { query, limit: -1 }))).toHaveLength(1);
    expect(JSON.parse(await run('search_rules', { query, limit: 0.5 }))).toHaveLength(1);
    await db.close();
  });

  it('finds monsters and items by structured filters', async () => {
    const { db, run } = await loaded();
    await setEnabled(db, 'tob', true);
    const all = JSON.parse(await run('find_monsters', { cr_max: 1 }));
    expect(all.map((m: { name: string }) => m.name).sort()).toEqual(['Goblin Warrior', 'Gray Ooze']);
    expect(JSON.parse(await run('find_monsters', { environment: 'mountain' }))[0]).toMatchObject({ name: 'Ash Drake', cr: '4', xp: 1100, cite: 'Tome of Beasts · Ash Drake' });
    expect(JSON.parse(await run('find_monsters', { cr_max: 1, exclude_ids: ['srd-2024_gray-ooze'] })).map((m: { name: string }) => m.name)).toEqual(['Goblin Warrior']);
    expect(JSON.parse(await run('find_items', { rarity: 'uncommon' }))[0]).toMatchObject({ name: 'Cloak of Elvenkind', rarity: 'uncommon' });
    await expect(run('find_monsters', { cr_max: 'high' })).rejects.toThrow('cr_max must be a number');
    await db.close();
  });

  it('describes the enabled books to the model', () => {
    expect(rulesPrompt(['SRD 5.2'])).toContain('[SRD 5.2 · Grappling](rule:');
    expect(rulesPrompt([])).toContain('No rules reference is enabled');
    expect(rulesPrompt([])).toContain('**Not RAW**');
  });
});
