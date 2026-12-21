import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SCHEMA_VERSION, addType, entityBody, entityMeta, getEntry, getWorldMeta, listEntries, renameEntity, setField,
} from '@worldstack/core';
import { EntityLoadError, StorageError, WorldStore } from '../src/index.js';
import type { Platform } from '../src/index.js';
import { nodePlatform } from '../src/node.js';
import { failingPlatform, tempDir } from './helpers.js';

const quiet = { snapshotOnOpen: false };

async function newWorld(dir?: string) {
  const d = dir ?? (await tempDir());
  const world = await WorldStore.create(d, { name: 'Ashfall' }, nodePlatform);
  const place = addType(world.index, { name: 'Location', icon: '', color: '', fields: [] });
  const person = addType(world.index, {
    name: 'Character', icon: '', color: '',
    fields: [{ label: 'Home', kind: 'link' }, { label: 'Title', kind: 'text' }],
  });
  return { dir: d, world, place, person };
}

function write(doc: Y.Doc, text: string, mentionId?: string): void {
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  if (mentionId) {
    const m = new Y.XmlElement('mention');
    m.setAttribute('entityId', mentionId);
    p.insert(1, [m]);
  }
  entityBody(doc).insert(entityBody(doc).length, [p]);
}

describe('WorldStore lifecycle', () => {
  it('creates a world and reopens it with index and entities intact', async () => {
    const { dir, world, person } = await newWorld();
    const aria = await world.createEntity(person.id, 'Aria Varn');
    setField(world.index, aria, person.fields[1]!.id, 'Tide-Reader');
    write(aria, 'Heir of the drowned estates.');
    const id = entityMeta(aria).id;
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(getWorldMeta(again.index).name).toBe('Ashfall');
    expect(listEntries(again.index).map((e) => e.name)).toEqual(['Aria Varn']);
    const doc = await again.entity(id);
    expect(entityBody(doc).toString()).toContain('Heir of the drowned estates.');
    await again.close();
  });

  it('refuses to open a world that is already open', async () => {
    const { dir, world } = await newWorld();
    await world.close();
    const first = await WorldStore.open(dir, nodePlatform, quiet);
    await expect(WorldStore.open(dir, nodePlatform, quiet)).rejects.toThrow('This world is open in another window');
    await first.close();
    const again = await WorldStore.open(dir, nodePlatform, quiet);
    await again.close();
  });

  it('refuses to create over an existing world or open a folder without one', async () => {
    const { dir, world } = await newWorld();
    await world.close();
    await expect(WorldStore.create(dir, { name: 'Again' }, nodePlatform)).rejects.toThrow(StorageError);
    await expect(WorldStore.open(await tempDir(), nodePlatform)).rejects.toThrow('No world');
  });

  it('returns the same loaded doc, and reloads after release', async () => {
    const { world, person } = await newWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    expect(await world.entity(id)).toBe(await world.entity(id));
    const before = await world.entity(id);
    world.releaseEntity(id);
    const after = await world.entity(id);
    expect(after).not.toBe(before);
    expect(entityMeta(after).name).toBe('Aria');
    await world.close();
  });

  it('gives concurrent callers the same doc', async () => {
    const { world, person } = await newWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    world.releaseEntity(id);
    const [a, b] = await Promise.all([world.entity(id), world.entity(id)]);
    expect(a).toBe(b);
    a.getMap('meta').set('name', 'Aria Varn');
    expect(entityMeta(b).name).toBe('Aria Varn');
    await world.close();
  });

  it('opens a world from a newer schema read-only', async () => {
    const { dir, world, person } = await newWorld();
    world.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    await world.close();
    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(again.access).toBe('readonly');
    await expect(again.createEntity(person.id, 'Nope')).rejects.toThrow('update to edit');
    await again.close();
  });
});

describe('read-only worlds', () => {
  async function readOnlyWorld() {
    const { dir, world, person } = await newWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    world.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    await world.close();
    return { dir, id };
  }

  it('does not persist edits', async () => {
    const { dir, id } = await readOnlyWorld();
    const ro = await WorldStore.open(dir, nodePlatform, quiet);
    expect(ro.access).toBe('readonly');
    const doc = await ro.entity(id);
    write(doc, 'Should not be saved.');
    doc.getMap('meta').set('name', 'Renamed');
    ro.index.getMap('meta').set('description', 'changed');
    await ro.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(entityBody(await again.entity(id)).toString()).not.toContain('Should not be saved.');
    expect(getEntry(again.index, id)?.name).toBe('Aria');
    expect(getWorldMeta(again.index).description).toBe('');
    await again.close();
  });

  it('leaves a .worldstack folder it did not create when a restore fails', async () => {
    const { dir } = await readOnlyWorld();
    const ro = await WorldStore.open(dir, nodePlatform);
    const [snap] = await ro.listSnapshots();
    await ro.close();
    const target = await tempDir();
    await mkdir(join(target, '.worldstack'));
    await writeFile(join(target, '.worldstack', 'keep.txt'), 'mine');
    await expect(WorldStore.restoreSnapshot(dir, snap!, target, nodePlatform)).rejects.toThrow(StorageError);
    expect(await readFile(join(target, '.worldstack', 'keep.txt'), 'utf8')).toBe('mine');
  });

  it('cannot be restored from a snapshot', async () => {
    const { dir } = await readOnlyWorld();
    const ro = await WorldStore.open(dir, nodePlatform);
    const [snap] = await ro.listSnapshots();
    await ro.close();
    const target = await tempDir();
    await expect(WorldStore.restoreSnapshot(dir, snap!, target, nodePlatform)).rejects.toThrow(StorageError);
    expect(await readdir(target)).toEqual([]); // nothing left behind, so a retry is possible
  });
});

describe('search and backlinks', () => {
  it('finds entities by name, field text and body, ignoring accents', async () => {
    const { world, person } = await newWorld();
    const aria = await world.createEntity(person.id, 'Aria Varn');
    setField(world.index, aria, person.fields[1]!.id, 'Tide-Reader');
    write(aria, 'She was born in Port Sél.');
    await world.createEntity(person.id, 'Corin Hale');
    expect((await world.search('aria')).map((h) => h.name)).toEqual(['Aria Varn']);
    expect((await world.search('tide')).map((h) => h.name)).toEqual(['Aria Varn']);
    const [hit] = await world.search('port sel');
    expect(hit?.snippet).toContain('[Sél]');
    expect(await world.search('')).toEqual([]);
    expect(await world.search('nobody')).toEqual([]);
    await world.close();
  });

  it('tracks backlinks from link fields and mentions, and updates them on edit', async () => {
    const { world, place, person } = await newWorld();
    const portSel = await world.createEntity(place.id, 'Port Sel');
    const portId = entityMeta(portSel).id;
    const aria = await world.createEntity(person.id, 'Aria');
    const corin = await world.createEntity(person.id, 'Corin');
    setField(world.index, aria, person.fields[0]!.id, [portId]);
    write(corin, 'Sails from ', portId);
    expect(await world.backlinks(portId)).toEqual([entityMeta(aria).id, entityMeta(corin).id].sort());
    setField(world.index, aria, person.fields[0]!.id, null);
    expect(await world.backlinks(portId)).toEqual([entityMeta(corin).id]);
    await world.close();
  });

  it('keeps the index name in step when the entity doc is renamed directly (e.g. by a remote update)', async () => {
    const { world, person } = await newWorld();
    const aria = await world.createEntity(person.id, 'Aria');
    aria.getMap('meta').set('name', 'Aria Varn');
    await world.flush();
    expect(getEntry(world.index, entityMeta(aria).id)?.name).toBe('Aria Varn');
    expect((await world.search('varn')).map((h) => h.name)).toEqual(['Aria Varn']);
    await world.close();
  });
});

describe('index sync on close', () => {
  it('keeps a direct rename in the index when closing right away', async () => {
    const { dir, world, person } = await newWorld();
    const aria = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(aria).id;
    await world.flush();
    aria.getMap('meta').set('name', 'Aria Varn');
    await world.close();
    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(getEntry(again.index, id)?.name).toBe('Aria Varn');
    await again.close();
  });
});

describe('trash', () => {
  it('trashes, restores and purges an entity', async () => {
    const { world, person } = await newWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    await world.trashEntity(id);
    expect(getEntry(world.index, id)).toBeUndefined();
    expect(await world.search('aria')).toEqual([]);
    expect((await world.listTrash()).map((t) => t.name)).toEqual(['Aria']);

    await world.restoreEntity(id);
    expect(getEntry(world.index, id)?.name).toBe('Aria');
    expect(await world.listTrash()).toEqual([]);
    expect((await world.search('aria')).map((h) => h.id)).toEqual([id]);

    await expect(world.purgeEntity(id)).rejects.toThrow('Only trashed');
    await world.trashEntity(id);
    await world.purgeEntity(id);
    expect(await world.listTrash()).toEqual([]);
    await expect(world.entity(id)).rejects.toThrow(EntityLoadError);
    await world.close();
  });
});

describe('corrupt data', () => {
  it('fails only the corrupt entity', async () => {
    const { dir, world, person } = await newWorld();
    const good = entityMeta(await world.createEntity(person.id, 'Good')).id;
    const bad = entityMeta(await world.createEntity(person.id, 'Bad')).id;
    await world.close();
    const db = await nodePlatform.openDb(join(dir, '.worldstack', 'world.sqlite'));
    await db.run('UPDATE updates SET data = ? WHERE doc = ?', [new Uint8Array([255, 0, 1]), `entity/${bad}`]);
    await db.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    await expect(again.entity(bad)).rejects.toBeInstanceOf(EntityLoadError);
    expect(entityMeta(await again.entity(good)).name).toBe('Good');
    const { docs, failed } = await again.entityDocsOfType(person.id);
    expect(docs.map((d) => entityMeta(d).name)).toEqual(['Good']);
    expect(failed.map((f) => f.entityId)).toEqual([bad]);
    await again.close();
  });
});

describe('failed writes', () => {
  it('heals after a failed write so later edits survive a reopen', async () => {
    const dir = await tempDir();
    const { platform, failing } = failingPlatform();
    const errors: unknown[] = [];
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, platform, { onError: (e) => errors.push(e) });
    const person = addType(world.index, { name: 'Character', icon: '', color: '', fields: [] });
    const aria = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(aria).id;
    await world.flush();
    expect(world.health).toEqual({ ok: true });

    failing.on = true;
    write(aria, 'First.');
    await expect(world.flush()).rejects.toThrow('injected');
    expect(world.health.ok).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
    write(aria, 'Second.');
    failing.on = false;
    write(aria, 'Third.');
    await world.flush();
    expect(world.health).toEqual({ ok: true });
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    const body = entityBody(await again.entity(id)).toString();
    expect(body).toContain('First.');
    expect(body).toContain('Second.');
    expect(body).toContain('Third.');
    await again.close();
  });

  it('heals on flush when no further edit comes', async () => {
    const dir = await tempDir();
    const { platform, failing } = failingPlatform();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, platform);
    const person = addType(world.index, { name: 'Character', icon: '', color: '', fields: [] });
    const aria = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(aria).id;
    await world.flush();
    failing.on = true;
    write(aria, 'Lost?');
    await expect(world.flush()).rejects.toThrow('injected');
    failing.on = false;
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(entityBody(await again.entity(id)).toString()).toContain('Lost?');
    await again.close();
  });
});

describe('unwritten updates', () => {
  async function failingWorld() {
    const dir = await tempDir();
    const { platform, failing } = failingPlatform();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, platform);
    const person = addType(world.index, { name: 'Character', icon: '', color: '', fields: [] });
    await world.flush();
    return { dir, world, failing, person };
  }

  it('heals a failed createEntity write (C1)', async () => {
    const { dir, world, failing, person } = await failingWorld();
    failing.on = true;
    const doc = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(doc).id;
    await expect(world.flush()).rejects.toThrow('injected');
    expect(world.health.ok).toBe(false);
    failing.on = false;
    write(doc, 'Later edit.');
    await world.flush();
    expect(world.health).toEqual({ ok: true });
    await world.close();
    const again = await WorldStore.open(dir, nodePlatform, quiet);
    const loaded = await again.entity(id);
    expect(entityMeta(loaded).name).toBe('Aria');
    expect(entityBody(loaded).toString()).toContain('Later edit.');
    await again.close();
  });

  it('does not let explicit writes report or consume earlier background errors (I1)', async () => {
    const { world, failing, person } = await failingWorld();
    const a = await world.createEntity(person.id, 'A');
    const bid = entityMeta(await world.createEntity(person.id, 'B')).id;
    await world.flush();
    failing.on = true;
    write(a, 'x');
    await world.search('zz'); // waits for the failing write without consuming its error
    failing.on = false;
    await world.trashEntity(bid);
    await world.restoreEntity(bid);
    await world.trashEntity(bid);
    await world.purgeEntity(bid);
    await world.putAsset(new Uint8Array([1, 2]), 'png');
    expect(getEntry(world.index, bid)).toBeUndefined();
    await expect(world.flush()).rejects.toThrow('injected');
    await world.close();
  });

  it('leaves the entity where it was when trashing or restoring fails (I2)', async () => {
    const { dir, world, failing, person } = await failingWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    await world.flush();
    failing.on = true;
    await expect(world.trashEntity(id)).rejects.toThrow('injected');
    expect(getEntry(world.index, id)?.name).toBe('Aria');
    failing.on = false;
    expect(await world.listTrash()).toEqual([]);
    expect(entityMeta(await world.entity(id)).name).toBe('Aria');

    await world.trashEntity(id);
    await world.flush(); // the trash's index update and reindexes are written before writes start failing
    failing.on = true;
    await expect(world.restoreEntity(id)).rejects.toThrow('injected');
    expect(getEntry(world.index, id)).toBeUndefined();
    failing.on = false;
    expect((await world.listTrash()).map((t) => t.id)).toEqual([id]);
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect(getEntry(again.index, id)).toBeUndefined();
    expect((await again.listTrash()).map((t) => t.id)).toEqual([id]);
    await again.close();
  });

  it('does not write back a failed edit of an entity that was purged', async () => {
    const { dir, world, failing, person } = await failingWorld();
    const doc = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(doc).id;
    await world.flush();
    failing.on = true;
    write(doc, 'Secret.');
    await world.search('zz'); // waits for the failing write without consuming its error
    failing.on = false;
    await world.trashEntity(id);
    await world.purgeEntity(id);
    await expect(world.flush()).rejects.toThrow('injected');
    await world.flush();
    expect(world.health).toEqual({ ok: true });
    await world.close();
    const db = await nodePlatform.openDb(join(dir, '.worldstack', 'world.sqlite'));
    expect(await db.all('SELECT 1 FROM updates WHERE doc = ?', [`entity/${id}`])).toEqual([]);
    await db.close();
  });

  it('keeps a failed edit when the doc is released and reloaded (C2)', async () => {
    const { dir, world, failing, person } = await failingWorld();
    const doc = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(doc).id;
    await world.flush();
    failing.on = true;
    write(doc, 'Failed edit.');
    await expect(world.flush()).rejects.toThrow('injected');
    failing.on = false;
    world.releaseEntity(id);
    const reloaded = await world.entity(id);
    expect(entityBody(reloaded).toString()).toContain('Failed edit.');
    write(reloaded, 'After reload.');
    await world.flush();
    expect(world.health).toEqual({ ok: true });
    await world.close();
    const again = await WorldStore.open(dir, nodePlatform, quiet);
    const body = entityBody(await again.entity(id)).toString();
    expect(body).toContain('Failed edit.');
    expect(body).toContain('After reload.');
    await again.close();
  });
});

describe('failed index writes', () => {
  it('retries a failed reindex on flush and recovers health', async () => {
    const dir = await tempDir();
    const { platform, failing } = failingPlatform();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, platform);
    const person = addType(world.index, { name: 'Character', icon: '', color: '', fields: [] });
    const aria = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(aria).id;
    await world.flush();
    failing.on = true;
    write(aria, 'Zephyrine');
    await expect(world.flush()).rejects.toThrow('injected');
    failing.on = false;
    await world.flush();
    expect((await world.search('zephyrine')).map((h) => h.id)).toEqual([id]);
    expect(world.health).toEqual({ ok: true });
    await world.close();
  });

});

describe('reads after a failed write', () => {
  it('do not throw or consume the write error', async () => {
    const dir = await tempDir();
    const { platform, failing } = failingPlatform();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, platform);
    const person = addType(world.index, { name: 'Character', icon: '', color: '', fields: [] });
    const aria = await world.createEntity(person.id, 'Aria');
    const id = entityMeta(aria).id;
    await world.flush();
    failing.on = true;
    write(aria, 'Unsaved.');
    expect((await world.search('aria')).map((h) => h.id)).toEqual([id]);
    expect(await world.backlinks(id)).toEqual([]);
    expect(await world.listTrash()).toEqual([]);
    expect(await world.assetPath('0'.repeat(64))).toBeUndefined();
    expect(world.health.ok).toBe(false);
    await expect(world.flush()).rejects.toThrow('injected');
    failing.on = false;
    await world.close();
  });
});

describe('handles and lifecycle', () => {
  function countingPlatform() {
    const handles = { open: 0 };
    const platform: Platform = {
      fs: nodePlatform.fs,
      async openDb(path) {
        const db = await nodePlatform.openDb(path);
        handles.open++;
        return { ...db, close: async () => { handles.open--; await db.close(); } };
      },
    };
    return { platform, handles };
  }

  it('releases the database when the index cannot be loaded', async () => {
    const { dir, world } = await newWorld();
    await world.close();
    const db = await nodePlatform.openDb(join(dir, '.worldstack', 'world.sqlite'));
    await db.run('UPDATE updates SET data = ? WHERE doc = ?', [new Uint8Array([255, 0, 1]), 'index']);
    await db.close();

    const { platform, handles } = countingPlatform();
    const failure = await WorldStore.open(dir, platform, quiet).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(StorageError);
    expect((failure as Error).message).toBe('World index could not be loaded');
    expect(handles.open).toBe(0);
    const reopened = await nodePlatform.openDb(join(dir, '.worldstack', 'world.sqlite'));
    await reopened.close();
  });

  it('releases the database when a world is not initialised', async () => {
    const dir = await tempDir();
    const { platform, handles } = countingPlatform();
    await expect(WorldStore.create(dir, { name: '' }, platform)).rejects.toThrow();
    expect(handles.open).toBe(0);
  });

  it('can be closed twice and refuses use after close', async () => {
    const { world, person } = await newWorld();
    await world.close();
    await world.close();
    await expect(world.createEntity(person.id, 'Late')).rejects.toThrow(StorageError);
    await expect(world.search('x')).rejects.toThrow(StorageError);
    await expect(world.flush()).rejects.toThrow(StorageError);
  });

  it('does not hand out a doc whose load finished after close', async () => {
    const { world, person } = await newWorld();
    const id = entityMeta(await world.createEntity(person.id, 'Aria')).id;
    world.releaseEntity(id);
    const loading = world.entity(id);
    await world.close();
    await expect(loading).rejects.toThrow('This world is closed');
  });

  it('closes the database even when the final flush fails', async () => {
    const dir = await tempDir();
    const { platform, failing } = failingPlatform();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, platform);
    failing.on = true;
    world.index.getMap('meta').set('description', 'unsaved');
    await expect(world.close()).rejects.toThrow('injected');
    await world.close();
    const db = await nodePlatform.openDb(join(dir, '.worldstack', 'world.sqlite'));
    await db.close();
  });
});

describe('assets', () => {
  it('stores each content once under its sha256', async () => {
    const { dir, world } = await newWorld();
    const bytes = new TextEncoder().encode('not really a png');
    const h1 = await world.putAsset(bytes, 'png');
    const h2 = await world.putAsset(bytes, 'png');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(await world.assetPath(h1)).toBe(join(dir, '.worldstack', 'assets', `${h1}.png`));
    expect(await readdir(join(dir, '.worldstack', 'assets'))).toEqual([`${h1}.png`]);
    expect(await world.assetPath('0'.repeat(64))).toBeUndefined();
    await expect(world.putAsset(bytes, '../x')).rejects.toThrow('Bad asset extension');
    await world.close();
  });
});

describe('asset files', () => {
  it('repairs a truncated asset file and accepts upper-case extensions', async () => {
    const { dir, world } = await newWorld();
    const bytes = new TextEncoder().encode('a complete image');
    const hash = await world.putAsset(bytes, 'png');
    const file = join(dir, '.worldstack', 'assets', `${hash}.png`);
    await writeFile(file, bytes.slice(0, 3));
    expect(await world.putAsset(bytes, 'PNG')).toBe(hash);
    expect(new Uint8Array(await readFile(file))).toEqual(bytes);
    expect(await world.assetPath(hash)).toBe(file);
    expect(await readdir(join(dir, '.worldstack', 'assets'))).toEqual([`${hash}.png`]);
    await world.close();
  });
});

describe('asset writes', () => {
  it('stores identical bytes put concurrently (I3)', async () => {
    const { dir, world } = await newWorld();
    const bytes = new Uint8Array(200_000).fill(7);
    const hashes = await Promise.all([world.putAsset(bytes, 'png'), world.putAsset(bytes, 'png'), world.putAsset(bytes, 'png')]);
    expect(new Set(hashes).size).toBe(1);
    expect(await readdir(join(dir, '.worldstack', 'assets'))).toEqual([`${hashes[0]}.png`]);
    await world.close();
  });

  it('refuses assets in a read-only world (I4)', async () => {
    const { dir, world } = await newWorld();
    world.index.getMap('meta').set('schemaVersion', SCHEMA_VERSION + 1);
    await world.close();
    const ro = await WorldStore.open(dir, nodePlatform, quiet);
    await expect(ro.putAsset(new Uint8Array([1, 2]), 'png')).rejects.toThrow('update to edit');
    expect(await readdir(join(dir, '.worldstack', 'assets'))).toEqual([]);
    await ro.close();
  });

  it('does not copy leftover temp files into a restored world', async () => {
    const { dir, world } = await newWorld();
    const hash = await world.putAsset(new Uint8Array([1, 2, 3]), 'png');
    await writeFile(join(dir, '.worldstack', 'assets', `${hash}.png.abc.tmp`), new Uint8Array([1]));
    const snap = await world.snapshot();
    await world.close();
    const target = await tempDir();
    const restored = await WorldStore.restoreSnapshot(dir, snap, target, nodePlatform);
    expect(await readdir(join(target, '.worldstack', 'assets'))).toEqual([`${hash}.png`]);
    await restored.close();
  });
});

describe('snapshots', () => {
  it('snapshots on open and restores a snapshot as a new world', async () => {
    const { dir, world, person } = await newWorld();
    await world.createEntity(person.id, 'Aria');
    const hash = await world.putAsset(new Uint8Array([1, 2, 3]), 'png');
    const originalId = getWorldMeta(world.index).id;
    await world.close();

    const opened = await WorldStore.open(dir, nodePlatform);
    const [snap] = await opened.listSnapshots();
    expect(snap).toMatch(/\.sqlite$/);
    await opened.createEntity(person.id, 'Added after the snapshot');
    await opened.close();

    const target = await tempDir();
    const restored = await WorldStore.restoreSnapshot(dir, snap!, target, nodePlatform);
    const meta = getWorldMeta(restored.index);
    expect(meta.id).not.toBe(originalId);
    expect(meta.name).toBe('Ashfall (restored)');
    expect(listEntries(restored.index).map((e) => e.name)).toEqual(['Aria']);
    expect(await restored.assetPath(hash)).toBe(join(target, '.worldstack', 'assets', `${hash}.png`));
    await restored.close();

    const original = await WorldStore.open(dir, nodePlatform, quiet);
    expect(getWorldMeta(original.index).id).toBe(originalId);
    expect(listEntries(original.index)).toHaveLength(2);
    await original.close();
  });

  it('takes two snapshots in the same millisecond without failing', async () => {
    const { world } = await newWorld();
    const at = new Date('2026-12-14T12:00:00Z');
    const first = await world.snapshot(at);
    expect(await world.snapshot(at)).toBe(first);
    await world.close();
  });

  it('finishes a snapshot started just before close', async () => {
    const { world } = await newWorld();
    const pending = world.snapshot();
    await world.close();
    await expect(pending).resolves.toMatch(/\.sqlite$/);
  });

  it('refuses snapshot names that are not snapshots', async () => {
    const { dir, world } = await newWorld();
    await world.close();
    const target = await tempDir();
    await expect(WorldStore.restoreSnapshot(dir, '../world.sqlite', target, nodePlatform)).rejects.toThrow(StorageError);
    expect(await readdir(target)).toEqual([]);
  });

  it('prunes snapshots outside the retention policy', async () => {
    const { world } = await newWorld();
    const base = new Date('2026-12-14T12:00:00Z').getTime();
    for (let d = 0; d < 40; d++) await world.snapshot(new Date(base - d * 86_400_000));
    const removed = await world.pruneSnapshots();
    expect(removed.length).toBeGreaterThan(0);
    expect((await world.listSnapshots()).length).toBe(40 - removed.length);
    expect((await world.listSnapshots()).length).toBeLessThanOrEqual(11);
    await world.close();
  });
});

describe('failed reindexes', () => {
  async function indexedWorld() {
    const { platform, failing } = failingPlatform();
    const world = await WorldStore.create(await tempDir(), { name: 'Ashfall' }, platform);
    const person = addType(world.index, { name: 'Character', icon: '', color: '', fields: [] });
    const aria = await world.createEntity(person.id, 'Aria');
    await world.flush();
    return { world, failing, person, aria, id: entityMeta(aria).id };
  }

  it.each([
    ['BEGIN', false],
    ['ROLLBACK', true],
  ])('records the failure and retries when %s throws', async (sql, failWrites) => {
    const { world, failing, aria } = await indexedWorld();
    failing.exec = [sql];
    failing.on = failWrites;
    renameEntity(world.index, aria, 'Brynn');
    await expect(world.flush()).rejects.toThrow('injected');
    failing.exec = [];
    failing.on = false;
    await world.flush();
    expect((await world.search('brynn')).map((h) => h.name)).toEqual(['Brynn']);
    expect(world.health).toEqual({ ok: true });
    await world.close();
  });

  it('retries with the reloaded doc after the entity was released', async () => {
    const { world, failing, aria, id } = await indexedWorld();
    failing.exec = ['BEGIN'];
    renameEntity(world.index, aria, 'Brynn');
    await expect(world.flush()).rejects.toThrow('injected');
    failing.exec = [];
    world.releaseEntity(id);
    const again = await world.entity(id);
    const flushed = world.flush(); // queues the retry first; the edit joins that pending reindex
    write(again, 'Lighthouse keeper.');
    await flushed;
    expect((await world.search('lighthouse')).map((h) => h.name)).toEqual(['Brynn']);
    await world.close();
  });

  it('clears a failed reindex when the entity is trashed', async () => {
    const { world, failing, aria, id } = await indexedWorld();
    failing.exec = ['BEGIN'];
    renameEntity(world.index, aria, 'Brynn');
    await expect(world.flush()).rejects.toThrow('injected');
    expect(world.health.ok).toBe(false);
    failing.exec = [];
    await world.trashEntity(id);
    await world.purgeEntity(id);
    expect(world.health).toEqual({ ok: true });
    await world.close();
  });
});

it('reloads named docs, applies incoming changes live and preserves visibility',async()=>{
  const {world:w,dir,person} = await newWorld();
  const id = entityMeta(await w.createTableEntity(person.id,'Moth')).id;
  expect(getEntry(w.index,id)).toBeUndefined();
  const names = ['entity/'+id+'/gm','known/p','journal','notes/p'];
  for (const name of names) {
    const [a,b] = await Promise.all([w.named(name),w.named(name)]);
    expect(a).toBe(b);
    write(a,name);
    const remote = new Y.Doc();
    remote.getMap('test').set('n',1);
    await w.receiveReplica(name,Y.encodeStateAsUpdate(remote));
    expect(a.getMap('test').get('n')).toBe(1);
  }
  await w.setPublic(id,true);
  expect(getEntry(w.index,id)?.name).toBe('Moth');
  await w.setPublic(id,false);
  await w.close();
  const r = await WorldStore.open(dir,nodePlatform,quiet);
  expect(getEntry(await r.named('gm-index'),id)?.name).toBe('Moth');
  expect(getEntry(r.index,id)).toBeUndefined();
  for (const name of names) expect(entityBody(await r.named(name)).toString()).toContain(name);
  await r.trashEntity(id);
  await r.restoreEntity(id);
  expect(getEntry(r.index,id)).toBeUndefined();
  expect(getEntry(await r.named('gm-index'),id)).toBeDefined();
  await r.close();
});

it('does not publish either half of a failed move', async()=>{
  const {platform,failing} = failingPlatform();
  const w = await WorldStore.create(await tempDir(),{name:'I'},platform);
  const t = addType(w.index,{name:'Hero',icon:'',color:'',fields:[]});
  const id = entityMeta(await w.createTableEntity(t.id,'Hidden')).id;
  await w.flush();
  failing.exec.push('COMMIT');
  await expect(w.setPublic(id,true)).rejects.toThrow('injected');
  failing.exec.length = 0;
  expect(getEntry(w.index,id)).toBeUndefined();
  expect(getEntry(await w.named('gm-index'),id)?.name).toBe('Hidden');
  await w.close();
});

it('persists all three end-session documents together', async () => {
  const C = await import('@worldstack/core');
  const { world: w, dir } = await newWorld();
  const t = C.ensureSessionType(w.index);
  const d = await w.createTableEntity(t.id, 'Session 1', 'public');
  C.seedSession(w.index, d, 1, '2026-12-16');
  const id = entityMeta(d).id, key = 'entity/' + id + '/gm';
  C.insertNpc((await w.named(key)).getXmlFragment('scratch'), 'friend');
  await w.finishSession(id);
  await w.close();
  const r = await WorldStore.open(dir, nodePlatform, quiet);
  expect(C.mentions(entityBody(await r.entity(id)))).toEqual(['friend']);
  expect((await r.named(key)).getXmlFragment('scratch').length).toBe(0);
  expect(entityBody(await r.named('journal')).toString()).toContain('Session 1');
  await r.close();
});

it('moves pre-Plan 9 GM-only values out of public docs once', async () => {
  const { world: w, dir } = await newWorld();
  const t = addType(w.index, { name: 'Agent', icon: '', color: '', fields: [{ label: 'Motive', kind: 'text', gmOnly: true }] });
  const f = t.fields[0]!.id;
  const doc = await w.createEntity(t.id, 'Wren'); // public, as every entity was before Plan 9
  const id = entityMeta(doc).id;
  doc.getMap('fields').set(f, 'Crown'); // where the old mirror and AI imports put GM-only values
  expect(await w.moveGmValues()).toBe(1);
  expect(doc.getMap('fields').has(f)).toBe(false);
  expect((await w.named('entity/' + id + '/gm')).getMap('fields').get(f)).toBe('Crown');
  doc.getMap('fields').set(f, 'Revealed'); // a later reveal must stay public
  expect(await w.moveGmValues()).toBe(0);
  await w.close();
  const r = await WorldStore.open(dir, nodePlatform, quiet);
  expect((await r.entity(id)).getMap('fields').get(f)).toBe('Revealed');
  expect((await r.named('entity/' + id + '/gm')).getMap('fields').get(f)).toBe('Crown');
  expect(await r.moveGmValues()).toBe(0);
  await r.close();
});

describe('conversations', () => {
  const msg = (text: string) => [{ role: 'user', parts: [{ type: 'text', text }] }, { role: 'assistant', parts: [] }];

  it('saves, lists newest first, reloads across reopen and deletes', async () => {
    const dir = await tempDir();
    const world = await WorldStore.create(dir, { name: 'Ashfall' }, nodePlatform);
    await world.saveConversation('a', 'First', msg('one'), [{ hash: 'h', name: 'x.png' }]);
    await new Promise((r) => setTimeout(r, 5));
    await world.saveConversation('b', 'Second', msg('two'));
    await world.close();

    const again = await WorldStore.open(dir, nodePlatform, quiet);
    expect((await again.listConversations()).map((c) => c.id)).toEqual(['b', 'a']);
    expect(await again.loadConversation('a')).toEqual({ messages: msg('one'), attachments: [{ hash: 'h', name: 'x.png' }] });
    await again.deleteConversation('b');
    expect(await again.loadConversation('b')).toBeUndefined();
    expect((await again.listConversations()).map((c) => c.id)).toEqual(['a']);
    await again.close();
  });

  it('drops malformed rows, rejects oversized ones and keeps 200', async () => {
    const world = (await newWorld()).world;
    await world.saveConversation('bad', 'Bad', [{ role: 'system', parts: [] }]);
    expect(await world.loadConversation('bad')).toBeUndefined();
    expect(await world.listConversations()).toEqual([]);
    await expect(world.saveConversation('big', 'Big', msg('x'.repeat(21_000_000)))).rejects.toBeInstanceOf(StorageError);
    for (let i = 0; i < 202; i++) await world.saveConversation(`c${i}`, 'T', msg('x'));
    expect(await world.listConversations()).toHaveLength(200);
    await world.close();
  });
});
