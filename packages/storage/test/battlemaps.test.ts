import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, type BattleMap } from '@worldstack/core';
import { StorageError, WorldStore } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

const quiet = { snapshotOnOpen: false };
const map = (id: string, name: string): BattleMap => ({
  id, name, image: 'b'.repeat(64), tags: ['docks'],
  grid: { kind: 'hex', size: 60, x: 0, y: 0, feet: 5 },
  tokens: [{ id: 't1', label: 'Goblin', x: 30, y: 35, cells: 1, color: '#a3392f' }],
});

describe('battle maps', () => {
  it('saves, replaces, lists and deletes battle maps across reopen', async () => {
    const dir = await tempDir();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
    await world.saveBattleMap(map('b1', 'Dockside'));
    await world.saveBattleMap(map('b2', 'Crypt'));
    await world.saveBattleMap({ ...map('b1', 'Dockside'), tokens: [] });
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    const list = await again.listBattleMaps();
    expect(list.map((m) => m.name)).toEqual(['Crypt', 'Dockside']);
    expect(list.find((m) => m.id === 'b1')?.tokens).toEqual([]);
    await again.deleteBattleMap('b2');
    expect((await again.listBattleMaps()).map((m) => m.id)).toEqual(['b1']);
    await again.close();
  });

  it('refuses invalid maps', async () => {
    const world = await WorldStore.create(await tempDir(), { name: 'Ashfall' }, nodePlatform);
    await expect(world.saveBattleMap({ ...map('b1', 'Bad'), image: 'nope' })).rejects.toThrow(StorageError);
    await world.saveBattleMap(map('b1', 'Dockside'));
    expect(await world.listBattleMaps()).toHaveLength(1);
    await world.close();
  });

  it('cannot change battle maps in a read-only world', async () => {
    const dir = await tempDir();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
    await world.saveBattleMap(map('b1', 'Dockside'));
    world.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    await world.close();
    const ro = await WorldStore.open(dir, nodePlatform, quiet);
    expect(await ro.listBattleMaps()).toHaveLength(1);
    await expect(ro.saveBattleMap(map('b2', 'Crypt'))).rejects.toThrow(StorageError);
    await expect(ro.deleteBattleMap('b1')).rejects.toThrow(StorageError);
    await ro.close();
  });

  it('keeps battle maps in snapshots', async () => {
    const dir = await tempDir();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
    await world.saveBattleMap(map('b1', 'Dockside'));
    const snapshot = await world.snapshot();
    await world.close();
    const restored = await WorldStore.restoreSnapshot(dir, snapshot, await tempDir(), nodePlatform, quiet);
    expect((await restored.listBattleMaps()).map((m) => m.id)).toEqual(['b1']);
    await restored.close();
  });
});
