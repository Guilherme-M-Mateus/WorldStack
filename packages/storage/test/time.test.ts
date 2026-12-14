import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  CALENDAR_TEMPLATES, SCHEMA_VERSION, addCalendar, addType, entityBody, entityMeta, fieldValuesAt, getEntry,
  recordChange, resolver, setBlockRange, setCampaignDate, setExistence, setField, updateCalendar,
} from '@worldstack/core';
import type { WorldDate } from '@worldstack/core';
import { WorldStore } from '../src/index.js';
import type { Platform } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { tempDir } from './helpers.js';

const d = (day: number): WorldDate => ({ day, precision: 'day', circa: false });

async function warWorld(dir?: string) {
  const world = await WorldStore.create(dir ?? (await tempDir()), { name: 'Ashfall' }, nodePlatform);
  const event = addType(world.index, { name: 'Event', icon: '', color: '', fields: [] });
  const place = addType(world.index, { name: 'Location', icon: '', color: '', fields: [{ label: 'Status', kind: 'text' }] });
  const status = place.fields[0]!.id;
  const siege = await world.createEntity(event.id, 'Siege of Highmoor');
  const siegeId = entityMeta(siege).id;
  setExistence(world.index, siege, { from: d(412) });
  const highmoor = await world.createEntity(place.id, 'Highmoor');
  setField(world.index, highmoor, status, 'Peaceful market town');
  recordChange(world.index, highmoor, status, 'Besieged fortress', { event: siegeId, edge: 'start' });
  return { world, siege, siegeId, highmoor, highmoorId: entityMeta(highmoor).id, status };
}

const dbPath = (dir: string) => join(dir, '.worldstack', 'world.sqlite');

/** Rewinds a closed world's file to the v1 layout, from before the anchors table. */
async function rewindToV1(dir: string) {
  const db = await nodePlatform.openDb(dbPath(dir));
  await db.exec('DROP TABLE anchors');
  await db.exec('DROP TABLE IF EXISTS meta');
  await db.exec('PRAGMA user_version = 1');
  await db.close();
}

/** Appends an index update to a closed world that sets its Yjs schema version. */
async function setSchemaVersion(dir: string, version: number) {
  const db = await nodePlatform.openDb(dbPath(dir));
  const index = new Y.Doc();
  for (const r of await db.all<{ data: Uint8Array }>("SELECT data FROM updates WHERE doc = 'index' ORDER BY id")) Y.applyUpdate(index, r.data);
  const before = Y.encodeStateVector(index);
  index.getMap('meta').set('schemaVersion', version);
  await db.run("INSERT INTO updates (doc, data) VALUES ('index', ?)", [Y.encodeStateAsUpdate(index, before)]);
  await db.close();
}

/** Whether a closed world still has its one-time full reindex to do. */
async function reindexPending(dir: string): Promise<boolean> {
  const db = await nodePlatform.openDb(dbPath(dir));
  const rows = await db.all("SELECT 1 FROM meta WHERE key = 'reindex_pending'");
  await db.close();
  return rows.length > 0;
}

const names = async (world: WorldStore, q: string) => (await world.search(q)).map((h) => h.name);

describe('search as of the campaign date', () => {
  it('without a campaign date finds every dated value', async () => {
    const { world } = await warWorld();
    expect(await names(world, 'peaceful')).toEqual(['Highmoor']);
    expect(await names(world, 'besieged')).toEqual(['Highmoor']);
    await world.close();
  });

  it('finds only what is true at the campaign date, and follows it when it moves', async () => {
    const { world } = await warWorld();
    setCampaignDate(world.index, d(400));
    expect(await names(world, 'peaceful')).toEqual(['Highmoor']);
    expect(await names(world, 'besieged')).toEqual([]);
    setCampaignDate(world.index, d(413));
    expect(await names(world, 'peaceful')).toEqual([]);
    expect(await names(world, 'besieged')).toEqual(['Highmoor']);
    await world.close();
  });

  it('follows an event when the GM moves it', async () => {
    const { world, siege } = await warWorld();
    setCampaignDate(world.index, d(413));
    expect(await names(world, 'besieged')).toEqual(['Highmoor']);
    setExistence(world.index, siege, { from: d(420) });
    expect(await names(world, 'besieged')).toEqual([]);
    expect(await names(world, 'peaceful')).toEqual(['Highmoor']);
    await world.close();
  });

  it('follows chains of events: moving the first moves facts anchored to the ones anchored to it', async () => {
    const { world, siege, siegeId, highmoorId, status } = await warWorld();
    const battle = await world.createEntity(getEntry(world.index, siegeId)!.typeId, 'Battle at the Gate');
    setExistence(world.index, battle, { from: { event: siegeId, edge: 'start' } }); // the battle opens the siege
    const fort = await world.createEntity(getEntry(world.index, highmoorId)!.typeId, 'Gate Fort');
    setField(world.index, fort, status, 'Quiet');
    recordChange(world.index, fort, status, 'Burning', { event: entityMeta(battle).id, edge: 'start' });
    setCampaignDate(world.index, d(413));
    expect(await names(world, 'burning')).toEqual(['Gate Fort']);
    setExistence(world.index, siege, { from: d(500) });
    expect(await names(world, 'burning')).toEqual([]);
    expect(await names(world, 'quiet')).toEqual(['Gate Fort']);
    await world.close();
  });

  it('terminates on a cycle of events anchored to each other', async () => {
    const { world, siegeId, highmoorId, status } = await warWorld();
    const typeId = getEntry(world.index, siegeId)!.typeId;
    const a = await world.createEntity(typeId, 'Feast');
    const b = await world.createEntity(typeId, 'Famine');
    setExistence(world.index, a, { from: { event: entityMeta(b).id, edge: 'start' } });
    setExistence(world.index, b, { from: { event: entityMeta(a).id, edge: 'start' } });
    const fort = await world.createEntity(getEntry(world.index, highmoorId)!.typeId, 'Gate Fort');
    setField(world.index, fort, status, { timeline: [{ from: { event: entityMeta(b).id, edge: 'start' }, value: 'Starving' }] });
    setExistence(world.index, a, { from: { event: entityMeta(b).id, edge: 'end' } }); // walks the cycle again
    expect(await names(world, 'starving')).toEqual(['Gate Fort']);
    await world.close();
  });

  it('reindexes facts anchored to an event when it is trashed and restored', async () => {
    const { world, siegeId } = await warWorld();
    setCampaignDate(world.index, d(400));
    expect(await names(world, 'besieged')).toEqual([]);
    await world.trashEntity(siegeId);
    // the anchor no longer resolves, so both sides of the change are open and the later entry shows
    expect(await names(world, 'besieged')).toEqual(['Highmoor']);
    await world.restoreEntity(siegeId);
    expect(await names(world, 'besieged')).toEqual([]);
    await world.close();
  });

  it('does not look up anchors to newly created entities, which nothing can be anchored to yet', async () => {
    let queries = 0;
    const platform: Platform = {
      fs: nodePlatform.fs,
      async openDb(path) {
        const db = await nodePlatform.openDb(path);
        return {
          ...db,
          exec: (sql) => db.exec(sql),
          run: (sql, params) => db.run(sql, params),
          close: () => db.close(),
          all: (sql, params) => {
            if (sql.includes('FROM anchors')) queries++;
            return db.all(sql, params);
          },
        };
      },
    };
    const world = await WorldStore.create(await tempDir(), { name: 'Ashfall' }, platform);
    const person = addType(world.index, { name: 'Character', icon: '', color: '', fields: [] });
    for (let i = 0; i < 10; i++) await world.createEntity(person.id, `Person ${i}`);
    await world.flush();
    expect(queries).toBe(0);
    await world.close();
  });

  it('indexes only body blocks visible at the campaign date', async () => {
    const { world, highmoor, siegeId } = await warWorld();
    const before = new Y.XmlElement('paragraph');
    before.insert(0, [new Y.XmlText('Orchards line the river')]);
    const after = new Y.XmlElement('paragraph');
    after.insert(0, [new Y.XmlText('Smoke rises over the walls')]);
    entityBody(highmoor).insert(0, [before, after]);
    setBlockRange(before, { to: { event: siegeId, edge: 'start' } });
    setBlockRange(after, { from: { event: siegeId, edge: 'start' } });
    setCampaignDate(world.index, d(413));
    expect(await names(world, 'orchards')).toEqual([]);
    expect(await names(world, 'smoke')).toEqual(['Highmoor']);
    await world.close();
  });

  it('keeps undated top-level text of the body searchable at the campaign date', async () => {
    const { world, highmoor } = await warWorld();
    entityBody(highmoor).insert(0, [new Y.XmlText('Loose words')]);
    setCampaignDate(world.index, d(1));
    expect(await names(world, 'loose')).toEqual(['Highmoor']);
    await world.close();
  });

  it('still finds entities that do not exist at the campaign date: GMs search across all time', async () => {
    const { world } = await warWorld();
    setCampaignDate(world.index, d(400)); // before the siege starts
    expect(await names(world, 'siege')).toEqual(['Siege of Highmoor']);
    await world.close();
  });

  it('does not index dates until there is a default calendar to write them in', async () => {
    const { world } = await warWorld();
    const t = addType(world.index, { name: 'Ruin', icon: '', color: '', fields: [{ label: 'Fell', kind: 'date' }] });
    const ruin = await world.createEntity(t.id, 'Old Keep');
    setField(world.index, ruin, t.fields[0]!.id, { day: 360 * 99, precision: 'year', circa: false });
    expect(await names(world, '100')).toEqual([]);
    addCalendar(world.index, CALENDAR_TEMPLATES[2]!);
    expect(await names(world, '100')).toEqual(['Old Keep']);
    await world.close();
  });

  it('finds dates written in the default calendar', async () => {
    const { world } = await warWorld();
    addCalendar(world.index, CALENDAR_TEMPLATES[2]!); // 360-day years, epoch 0: day 412 is in year 2
    const t = addType(world.index, { name: 'Ruin', icon: '', color: '', fields: [{ label: 'Fell', kind: 'date' }] });
    const ruin = await world.createEntity(t.id, 'Old Keep');
    setField(world.index, ruin, t.fields[0]!.id, { day: 360 * 99, precision: 'year', circa: false });
    expect(await names(world, '100')).toEqual(['Old Keep']);
    expect(await names(world, '23rd month 2')).toEqual(['Siege of Highmoor']); // its start: day 412 = 23rd of Month 2, year 2
    await world.close();
  });
});

describe('changes caused by an event', () => {
  it('lists anchored facts, and forgets them when they are no longer anchored', async () => {
    const { world, siegeId, highmoor, highmoorId, status } = await warWorld();
    expect(await world.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    setField(world.index, highmoor, status, 'Rebuilt');
    expect(await world.causedBy(siegeId)).toEqual([]);
    setExistence(world.index, highmoor, { from: { event: siegeId, edge: 'end' } });
    expect(await world.causedBy(siegeId)).toEqual([{ id: highmoorId, where: 'exists' }]);
    await world.close();
  });

  it('forgets facts of trashed entities, and lists them again once restored', async () => {
    const { world, siegeId, highmoorId, status } = await warWorld();
    await world.trashEntity(highmoorId);
    expect(await world.causedBy(siegeId)).toEqual([]);
    await world.restoreEntity(highmoorId);
    expect(await world.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    await world.close();
  });

  it('keeps an event\'s dates across trash and restore, so facts anchored to it resolve again', async () => {
    const { world, siegeId, highmoor, status } = await warWorld();
    await world.trashEntity(siegeId);
    expect(resolver(world.index)({ event: siegeId, edge: 'start' })).toBeUndefined();
    await world.restoreEntity(siegeId);
    expect(getEntry(world.index, siegeId)?.exists).toEqual({ from: d(412) });
    expect(fieldValuesAt(world.index, highmoor, 411)[status]).toBe('Peaceful market town');
    expect(fieldValuesAt(world.index, highmoor, 413)[status]).toBe('Besieged fortress');
    await world.close();
  });

  it('is rebuilt for worlds saved before the anchors table existed', async () => {
    const dir = await tempDir();
    const { world, siegeId, highmoorId, status } = await warWorld(dir);
    await world.close();
    await rewindToV1(dir);
    const again = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
    expect(await again.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    await again.close();
    expect(await reindexPending(dir)).toBe(false);
  });

  it('is rebuilt on the first read-write open, even after a read-only one', async () => {
    const dir = await tempDir();
    const { world, siegeId, highmoorId, status } = await warWorld(dir);
    await world.close();
    await rewindToV1(dir);
    await setSchemaVersion(dir, SCHEMA_VERSION + 1);
    const ro = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
    expect(ro.access).toBe('readonly');
    await ro.close();
    expect(await reindexPending(dir)).toBe(true);
    await setSchemaVersion(dir, SCHEMA_VERSION);
    const rw = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
    expect(await rw.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    await rw.close();
    expect(await reindexPending(dir)).toBe(false);
  });

  it('keeps the rebuild pending until a flush in which every reindex succeeded', async () => {
    const dir = await tempDir();
    const { world, siegeId, highmoorId, status } = await warWorld(dir);
    await world.close();
    await rewindToV1(dir);
    const failing = { on: true };
    const platform: Platform = {
      fs: nodePlatform.fs,
      async openDb(path) {
        const db = await nodePlatform.openDb(path);
        return {
          ...db,
          exec: (sql) => db.exec(sql),
          all: (sql, params) => db.all(sql, params),
          close: () => db.close(),
          run: async (sql, params) => {
            if (failing.on && sql.startsWith('INSERT INTO anchors')) throw new Error('injected anchors failure');
            return db.run(sql, params);
          },
        };
      },
    };
    const broken = await WorldStore.open(dir, platform, { snapshotOnOpen: false });
    await expect(broken.flush()).rejects.toThrow('injected');
    await broken.close().catch(() => {});
    expect(await reindexPending(dir)).toBe(true);
    const again = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
    expect(await again.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    await again.close();
    expect(await reindexPending(dir)).toBe(false);
  });

  it('is not kept pending by an entity too corrupt to load, which health still reports', async () => {
    const dir = await tempDir();
    const { world, siegeId, highmoorId, status } = await warWorld(dir);
    const bad = entityMeta(await world.createEntity(getEntry(world.index, highmoorId)!.typeId, 'Bad')).id;
    await world.close();
    await rewindToV1(dir);
    const db = await nodePlatform.openDb(dbPath(dir));
    await db.run('UPDATE updates SET data = ? WHERE doc = ?', [new Uint8Array([255, 0, 1]), `entity/${bad}`]);
    await db.close();
    const again = await WorldStore.open(dir, nodePlatform, { snapshotOnOpen: false });
    expect(await again.causedBy(siegeId)).toEqual([{ id: highmoorId, where: { field: status } }]);
    await expect(again.flush()).rejects.toThrow();
    expect(again.health.ok).toBe(false);
    await again.close().catch(() => {});
    expect(await reindexPending(dir)).toBe(false);
  });
});

describe('reindexing when time settings change', () => {
  async function countingWorld() {
    const counter = { searchWrites: 0 };
    const platform: Platform = {
      fs: nodePlatform.fs,
      async openDb(path) {
        const db = await nodePlatform.openDb(path);
        return {
          exec: (sql) => db.exec(sql),
          all: (sql, params) => db.all(sql, params),
          close: () => db.close(),
          run: (sql, params) => {
            if (sql.startsWith('INSERT INTO search')) counter.searchWrites++;
            return db.run(sql, params);
          },
        };
      },
    };
    const world = await WorldStore.create(await tempDir(), { name: 'Ashfall' }, platform);
    const t = addType(world.index, { name: 'Ruin', icon: '', color: '', fields: [] });
    for (const n of ['Old Keep', 'Salt Tower', 'Ash Gate']) await world.createEntity(t.id, n);
    /** Search rows written since the last call. */
    const writes = async () => {
      await world.flush();
      const n = counter.searchWrites;
      counter.searchWrites = 0;
      return n;
    };
    return { world, writes };
  }

  it('happens only when the campaign date actually changes', async () => {
    const { world, writes } = await countingWorld();
    setCampaignDate(world.index, d(5));
    expect(await writes()).toBe(3);
    setCampaignDate(world.index, d(5));
    expect(await writes()).toBe(0);
    setCampaignDate(world.index, { circa: false, precision: 'day', day: 5 }); // the same date, keys in another order
    expect(await writes()).toBe(0);
    setCampaignDate(world.index, d(6));
    expect(await writes()).toBe(3);
    await world.close();
  });

  it('happens for edits of the default calendar only', async () => {
    const { world, writes } = await countingWorld();
    const main = addCalendar(world.index, CALENDAR_TEMPLATES[2]!);
    const other = addCalendar(world.index, CALENDAR_TEMPLATES[0]!);
    await writes();
    updateCalendar(world.index, { ...other, name: 'Elven reckoning' });
    expect(await writes()).toBe(0);
    updateCalendar(world.index, { ...main, name: 'Imperial reckoning' });
    expect(await writes()).toBe(3);
    await world.close();
  });
});
