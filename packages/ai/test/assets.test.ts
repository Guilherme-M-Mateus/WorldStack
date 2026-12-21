// packages/ai/test/assets.test.ts
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as C from '@worldstack/core';
import { WorldStore } from '@worldstack/storage';
import { nodePlatform } from '@worldstack/storage/node';
import { changeSetWriter, listChangeSets } from '../src/changes/sets.js';
import { loadBank, searchBank, tableTools, worldTools, type BankAsset } from '../src/index.js';

const asset = (id: string, kind: BankAsset['kind'], tags: string[], title: string): BankAsset => ({
  collection: 'Artwork', id, kind, tags, title, creator: 'Anon', date: '1890', license: 'CC0', source: 'https://example.org/' + id,
  image: 'https://www.artic.edu/iiif/2/' + id + '/full/843,/0/default.jpg', thumb: 'https://www.artic.edu/iiif/2/' + id + '/full/200,/0/default.jpg',
});
const assets = [
  asset('aic:1', 'person', ['dwarf', 'blacksmith', 'forge'], 'The Smith'),
  asset('aic:2', 'person', ['elf', 'fairy'], 'Elf Queen'),
  asset('aic:3', 'weather', ['storm', 'sea'], 'Storm at Sea'),
];
vi.mock('../src/assets/bank.json', () => ({ default: { version: 1, generated: 'test', assets } }));

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3);

it('ranks tag matches over title matches, requires every word and filters by kind', () => {
  expect(searchBank(assets, 'dwarf smith').map(a => a.id)).toEqual(['aic:1']);
  expect(searchBank(assets, 'storm').map(a => a.id)).toEqual(['aic:3']);
  expect(searchBank(assets, 'storm', 'person')).toEqual([]);
  expect(searchBank(assets, 'elf goblin')).toEqual([]);
  expect(searchBank(assets, '', undefined, 2)).toHaveLength(2);
});

it('searches each collection and resolves every bundled image', async () => {
  const bank = await loadBank();
  expect(searchBank(bank, 'person')[0]?.collection).toBe('Characters');
  expect(new Set(bank.map(a => a.id)).size).toBe(bank.length);
  for (const [collection, query] of Object.entries({
    Artwork: 'blacksmith', Characters: 'old wizard', Items: 'steel armor', Locations: 'forest', 'Battle Maps': 'castle',
  })) {
    expect(searchBank(bank, query, undefined, 1, collection)[0]?.collection).toBe(collection);
  }
  for (const setting of ['forests', 'caves', 'dungeons', 'taverns', 'villages', 'city streets', 'ruins']) {
    const matches = searchBank(bank, 'fantasy ' + setting, 'battlemap', 12, 'Battle Maps');
    expect(matches.length, setting).toBeGreaterThan(0);
  }
  for (const asset of bank.filter(a => a.collection !== 'Artwork')) {
    expect(asset.source).toMatch(/^https:\/\//);
    expect(asset.license).toMatch(/^(CC0|Public domain)$/);
    const file = new URL('../../../apps/desktop/public' + asset.image, import.meta.url);
    const bytes = await readFile(file);
    expect(bytes.length).toBeGreaterThan(0);
    if (asset.gridSize && asset.image.endsWith('.png')) {
      expect(bytes.readUInt32BE(16) % asset.gridSize, asset.title).toBe(0);
      expect(bytes.readUInt32BE(20) % asset.gridSize, asset.title).toBe(0);
    }
  }
});

it('finds assets, imports one into an image proposal with credit, and gives tokens bank faces', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'worldstack-ai-'));
  dirs.push(dir);
  const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
  const person = C.addType(world.index, { name: 'Person', icon: 'user', color: '#000000', fields: [{ label: 'Portrait', kind: 'image' }] });
  const velk = C.entityMeta(await world.createEntity(person.id, 'Velk')).id;
  const fetched: string[] = [];
  const fetch = async (url: string) => (fetched.push(url), url.includes('aic:3') ? Uint8Array.of(60, 104, 116) : jpeg);
  const tools = worldTools({ world, visible: () => true, audience: { role: 'owner' }, assets: fetch,
    propose: { author: 'chat', writer: changeSetWriter(world, 'chat') } });
  const run = (name: string, input: unknown) => tools.find(t => t.name === name)!.run(input) as Promise<string>;
  expect(JSON.parse(await run('find_assets', { query: 'blacksmith' }))).toEqual([{ id: 'aic:1', collection: 'Artwork', kind: 'person', title: 'The Smith', creator: 'Anon', date: '1890', tags: ['dwarf', 'blacksmith', 'forge'] }]);
  expect(await run('find_assets', { query: 'goblin' })).toContain('Nothing matched');
  await expect(run('propose_image', { entity: velk, field: 'Portrait' })).rejects.toThrow('either attachment or asset');
  await expect(run('propose_image', { entity: velk, field: 'Portrait', asset: 'aic:9' })).rejects.toThrow('No asset aic:9');
  await expect(run('propose_image', { entity: velk, field: 'Portrait', asset: 'aic:3' })).rejects.toThrow('did not download as an image');
  expect(await run('propose_image', { entity: velk, field: 'Portrait', asset: 'aic:1', note: 'A face for Velk' })).toContain('Proposed');
  const [set] = await listChangeSets(world);
  const hash = await world.putAsset(jpeg, 'jpg');
  expect(set!.ops).toMatchObject([{ kind: 'image', entityId: velk, hash }]);
  expect(set!.note).toMatch(/A face for Velk Image: "The Smith" by Anon, 1890 \(CC0, https:\/\/example.org\/aic:1\)/);
  expect(fetched.at(-1)).toBe(assets[0]!.image);

  const image = await world.putAsset(Uint8Array.of(71, 73, 70, 56, 57, 97, 3, 0, 4, 0), 'gif');
  await world.saveBattleMap({ id: 'b1', name: 'Forge', image, tags: [], grid: null, tokens: [] });
  const changed = vi.fn();
  const table = tableTools({ world, levels: async () => [], onCard() {}, assets: fetch, onBattleMap: changed });
  await table.find(t => t.name === 'edit_battlemap')!.run({ id: 'b1', add: [{ label: 'Smith', x: 10, y: 10, image: 'asset:aic:1' }] });
  expect((await world.listBattleMaps())[0]!.tokens).toMatchObject([{ label: 'Smith', image: hash }]);
  expect(changed).toHaveBeenCalledOnce();
  const maps = JSON.parse(await run('find_assets', { collection: 'Battle Maps', query: 'shuttle' }));
  const importMap = table.find(t => t.name === 'import_battlemap')!;
  await expect(importMap.run({ asset: 'aic:1' })).rejects.toThrow('Battle Maps');
  await importMap.run({ asset: maps[0].id });
  expect(await world.listBattleMaps()).toContainEqual(expect.objectContaining({
    name: maps[0].title, grid: { kind: 'square', size: 100, feet: 5, x: 0, y: 0 }, tokens: [],
  }));
  expect(changed).toHaveBeenCalledTimes(2);
  await world.close();
});
